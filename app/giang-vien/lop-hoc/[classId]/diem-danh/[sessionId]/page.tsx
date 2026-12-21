'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import { getClassById, getClassMembers } from '@/services/classService';
import { getSessionById, updateManualAttendance } from '@/services/attendanceService';
import { ClassItem, LessonSession, ClassMember, AttendanceRecord, AttendanceStatus } from '@/types';
import { formatDate, getAttendanceStatusBadge, compareVietnameseNames } from '@/lib/utils';
import { collection, query, where, onSnapshot, deleteDoc, doc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import {
  Users,
  ArrowLeft,
  Loader2,
  Trash2,
  Download,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import Link from 'next/link';
import { toast } from 'sonner';

export default function TeacherAttendanceDashboardPage() {
  const params = useParams();
  const classId = params.classId as string;
  const sessionId = params.sessionId as string;
  const { user } = useAuth();

  const [classData, setClassData] = useState<ClassItem | null>(null);
  const [sessionData, setSessionData] = useState<LessonSession | null>(null);
  const [members, setMembers] = useState<ClassMember[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [filterStatus, setFilterStatus] = useState<string>('all');

  useEffect(() => {
    async function initData() {
      try {
        const [cData, sData, cMembers] = await Promise.all([
          getClassById(classId),
          getSessionById(sessionId),
          getClassMembers(classId),
        ]);
        setClassData(cData);
        setSessionData(sData);
        setMembers(cMembers);
      } catch (err) {
        console.error('Lỗi tải dữ liệu:', err);
        toast.error('Không thể tải thông tin phiên điểm danh');
      } finally {
        setLoading(false);
      }
    }

    if (classId && sessionId) {
      initData();
    }
  }, [classId, sessionId]);

  useEffect(() => {
    if (!sessionId) return;

    const q = query(collection(db, 'attendance'), where('sessionId', '==', sessionId));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const records = snapshot.docs.map(
          (d) => ({ id: d.id, ...d.data() } as AttendanceRecord)
        );
        setAttendanceRecords(records);
      },
      (error) => {
        console.error('Lỗi lắng nghe điểm danh:', error);
      }
    );

    return () => unsubscribe();
  }, [sessionId]);

  // Khử trùng lặp thành viên lớp theo MSSV hoặc userId (tránh đếm trùng do dữ liệu cũ)
  const uniqueMembers: ClassMember[] = [];
  const seenMemberKeys = new Set<string>();
  for (const m of members) {
    const codeKey = (m.studentCode || m.user?.studentCode || '').trim().toUpperCase();
    const uidKey = (m.userId || '').trim();
    const key = codeKey || uidKey || m.id;
    if (seenMemberKeys.has(key)) continue;
    seenMemberKeys.add(key);
    uniqueMembers.push(m);
  }

  const studentRows = uniqueMembers.map((m) => {
    const mCode = (m.studentCode || m.user?.studentCode || '').trim().toUpperCase();
    const record = attendanceRecords.find(
      (a) =>
        (a.studentCode && mCode && a.studentCode.trim().toUpperCase() === mCode) ||
        (a.userId && a.userId === m.userId)
    );
    return {
      member: m,
      record: record || null,
      status: record ? record.status : ('absent' as AttendanceStatus),
      checkInTime: record?.checkInTime,
      method: record?.method || 'manual',
    };
  });

  // Tìm các sinh viên điểm danh qua cổng mà chưa có trong danh sách thành viên ban đầu (khử trùng lặp)
  const existingCodes = new Set(uniqueMembers.map((m) => (m.studentCode || m.user?.studentCode || '').trim().toUpperCase()).filter(Boolean));
  const existingUids = new Set(uniqueMembers.map((m) => m.userId).filter(Boolean));
  const seenExtraKeys = new Set<string>();

  const extraRows = attendanceRecords
    .filter((a) => {
      const aCode = (a.studentCode || '').trim().toUpperCase();
      if ((aCode && existingCodes.has(aCode)) || (a.userId && existingUids.has(a.userId))) {
        return false;
      }
      const key = aCode || a.userId || a.id;
      if (seenExtraKeys.has(key)) return false;
      seenExtraKeys.add(key);
      return true;
    })
    .map((a) => ({
      member: {
        id: a.id,
        classId: a.classId || classId,
        userId: a.userId || a.studentCode,
        studentCode: a.studentCode,
        fullName: a.studentName || 'Sinh viên ' + a.studentCode,
        gender: (a as any).gender,
        dateOfBirth: (a as any).dateOfBirth,
        phone: (a as any).phone,
        active: true,
      } as unknown as ClassMember,
      record: a,
      status: a.status || ('present' as AttendanceStatus),
      checkInTime: a.checkInTime || a.createdAt,
      method: a.method || 'portal',
    }));

  // Sắp xếp toàn bộ danh sách sinh viên theo thứ tự bảng chữ cái A, B, C (Tên chính, sau đó Họ và Tên đệm)
  const allRows = [...studentRows, ...extraRows].sort((a, b) => {
    const nameA = a.member.fullName || (a.member as any).user?.fullName || '';
    const nameB = b.member.fullName || (b.member as any).user?.fullName || '';
    const cmp = compareVietnameseNames(nameA, nameB);
    if (cmp !== 0) return cmp;
    const codeA = a.member.studentCode || (a.member as any).user?.studentCode || '';
    const codeB = b.member.studentCode || (b.member as any).user?.studentCode || '';
    return codeA.localeCompare(codeB);
  });

  const totalStudents = allRows.length;
  const presentCount = allRows.filter((r) => r.status === 'present').length;
  const lateCount = allRows.filter((r) => r.status === 'late').length;
  const excusedCount = allRows.filter((r) => r.status === 'excused').length;
  const absentCount = totalStudents - presentCount - lateCount - excusedCount;
  const attendanceRate =
    totalStudents > 0
      ? Math.round(((presentCount + lateCount) / totalStudents) * 100)
      : 0;

  const filteredRows = allRows.filter((r) => {
    if (filterStatus === 'all') return true;
    return r.status === filterStatus;
  });

  const handleManualChange = async (
    userId: string,
    studentCode: string,
    studentName: string,
    newStatus: AttendanceStatus
  ) => {
    try {
      await updateManualAttendance({
        sessionId,
        classId,
        userId,
        studentCode,
        studentName,
        status: newStatus,
        markedBy: user?.uid || 'teacher',
      });
      toast.success('Đã cập nhật trạng thái: ' + newStatus);
    } catch (err) {
      toast.error('Lỗi khi cập nhật điểm danh');
    }
  };

  const handleDeleteRecord = async (recordId?: string, studentCode?: string, memberDocId?: string) => {
    if (!confirm(`Bạn có chắc muốn xóa bản ghi (${studentCode || ''}) khỏi bảng điểm danh?`)) return;
    try {
      if (recordId) {
        await deleteDoc(doc(db, 'attendance', recordId));
        setAttendanceRecords((prev) => prev.filter((a) => a.id !== recordId));
      }
      if (studentCode) {
        try {
          await deleteDoc(doc(db, 'attendance', `${sessionId}_${studentCode}`));
          setAttendanceRecords((prev) => prev.filter((a) => a.studentCode !== studentCode));
        } catch {}
        try {
          await deleteDoc(doc(db, 'classMembers', `${classId}_${studentCode}`));
        } catch {}
      }
      if (memberDocId) {
        try {
          await deleteDoc(doc(db, 'classMembers', memberDocId));
          setMembers((prev) => prev.filter((m) => m.id !== memberDocId));
        } catch {}
      }
      toast.success(`Đã xóa bản ghi ${studentCode || ''}`);
    } catch (err) {
      toast.error('Lỗi khi xóa điểm danh');
    }
  };

  const handleExportSessionExcel = () => {
    if (allRows.length === 0) {
      toast.info('Chưa có dữ liệu sinh viên trong buổi học này để xuất Excel');
      return;
    }

    const statusLabelMap: Record<string, string> = {
      present: 'Có mặt',
      late: 'Đi trễ',
      excused: 'Có phép',
      absent: 'Vắng mặt',
    };

    const exportData = allRows.map((r, idx) => ({
      'STT': idx + 1,
      'Mã SV': r.member.studentCode || r.member.user?.studentCode || r.record?.studentCode || '--',
      'Họ và tên': r.member.fullName || r.member.user?.fullName || r.record?.studentName || 'Sinh viên',
      'Giới tính': r.member.gender || r.member.user?.gender || (r.record as any)?.gender || 'Nam',
      'Ngày sinh': r.member.dateOfBirth || r.member.user?.dateOfBirth || (r.record as any)?.dateOfBirth || '--',
      'Số điện thoại': r.member.phone || r.member.user?.phone || (r.record as any)?.phone || '--',
      'Lớp': classData?.className || classData?.classCode || '',
      'Buổi học': sessionData?.title || '',
      'Ngày học': sessionData ? formatDate(sessionData.date, 'dd/MM/yyyy') : '',
      'Trạng thái': statusLabelMap[r.status] || r.status,
      'Thời gian ghi nhận': r.checkInTime ? formatDate(r.checkInTime, 'HH:mm:ss dd/MM/yyyy') : '--',
    }));

    const ws = XLSX.utils.json_to_sheet(exportData);
    ws['!cols'] = [
      { wch: 6 },
      { wch: 15 },
      { wch: 25 },
      { wch: 10 },
      { wch: 14 },
      { wch: 15 },
      { wch: 22 },
      { wch: 25 },
      { wch: 14 },
      { wch: 14 },
      { wch: 22 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'DiemDanhBuoiHoc');
    const safeClass = (classData?.classCode || 'Lop').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeTitle = (sessionData?.title || 'BuoiHoc').replace(/[^a-zA-Z0-9À-ỹ_-]/g, '_').slice(0, 30);
    XLSX.writeFile(wb, `Diem_danh_${safeClass}_${safeTitle}.xlsx`);
    toast.success('Đã xuất file Excel riêng cho buổi học này!');
  };

  if (loading) {
    return (
      <div className="py-24 flex flex-col items-center justify-center text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600 mb-2" />
        <p className="text-xs font-medium">Đang tải bảng điểm danh...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          href={'/giang-vien/lop-hoc/' + classId + '/buoi-hoc'}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-indigo-600 mb-3 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Quay lại danh sách buổi học</span>
        </Link>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200">
                {classData?.classCode}
              </span>
              <span className="text-xs text-slate-400 font-medium">
                {sessionData && formatDate(sessionData.date, 'dd/MM/yyyy')}
              </span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 mt-1">
              Bảng điểm danh: {sessionData?.title}
            </h1>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleExportSessionExcel}
              className="py-2 px-3.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-2xl shadow-sm flex items-center gap-1.5 cursor-pointer transition-all active:scale-95"
            >
              <Download className="w-4 h-4" />
              <span>Xuất Excel buổi này</span>
            </button>
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-2xl text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              Dữ liệu Realtime
            </span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
        <div className="bg-white p-4 rounded-2xl shadow-card border border-slate-200/80">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block">
            Tổng sinh viên
          </span>
          <span className="text-2xl font-black text-slate-800 mt-1 block">
            {totalStudents}
          </span>
        </div>

        <div className="bg-white p-4 rounded-2xl shadow-card border border-emerald-100 bg-emerald-50/20">
          <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-600 block">
            Có mặt
          </span>
          <span className="text-2xl font-black text-emerald-700 mt-1 block">
            {presentCount}
          </span>
        </div>

        <div className="bg-white p-4 rounded-2xl shadow-card border border-amber-100 bg-amber-50/20">
          <span className="text-[11px] font-bold uppercase tracking-wider text-amber-600 block">
            Đi trễ
          </span>
          <span className="text-2xl font-black text-amber-700 mt-1 block">
            {lateCount}
          </span>
        </div>

        <div className="bg-white p-4 rounded-2xl shadow-card border border-rose-100 bg-rose-50/20">
          <span className="text-[11px] font-bold uppercase tracking-wider text-rose-600 block">
            Vắng mặt
          </span>
          <span className="text-2xl font-black text-rose-700 mt-1 block">
            {absentCount}
          </span>
        </div>

        <div className="bg-white p-4 rounded-2xl shadow-card border border-blue-100 bg-blue-50/20">
          <span className="text-[11px] font-bold uppercase tracking-wider text-blue-600 block">
            Có phép
          </span>
          <span className="text-2xl font-black text-blue-700 mt-1 block">
            {excusedCount}
          </span>
        </div>

        <div className="bg-white p-4 rounded-2xl shadow-card border border-indigo-100 bg-indigo-50/20">
          <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 block">
            Tỷ lệ có mặt
          </span>
          <span className="text-2xl font-black text-indigo-700 mt-1 block">
            {attendanceRate}%
          </span>
        </div>
      </div>

      <div className="bg-white p-3 rounded-2xl shadow-card border border-slate-200/80 flex items-center justify-between">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {[
            { key: 'all', label: 'Tất cả (' + studentRows.length + ')' },
            { key: 'present', label: 'Có mặt (' + presentCount + ')' },
            { key: 'late', label: 'Đi trễ (' + lateCount + ')' },
            { key: 'absent', label: 'Vắng (' + absentCount + ')' },
            { key: 'excused', label: 'Có phép (' + excusedCount + ')' },
          ].map((tab) => (
            <button
              key={tab.key}
              onClick={() => setFilterStatus(tab.key)}
              className={'px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ' + (
                filterStatus === tab.key
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white rounded-3xl shadow-card border border-slate-200/80 overflow-hidden">
        {filteredRows.length === 0 ? (
          <div className="py-16 text-center text-slate-400">
            <Users className="w-12 h-12 mx-auto text-slate-300 mb-2" />
            <p className="text-sm font-semibold text-slate-600">Không có dữ liệu phù hợp</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider">
                <tr>
                  <th className="px-3 py-3.5 text-center w-10">STT</th>
                  <th className="px-4 py-3.5">Mã SV</th>
                  <th className="px-4 py-3.5">Họ và tên</th>
                  <th className="px-3 py-3.5">Giới tính</th>
                  <th className="px-3 py-3.5">Ngày sinh</th>
                  <th className="px-3 py-3.5">Số điện thoại</th>
                  <th className="px-4 py-3.5">Lớp đang học</th>
                  <th className="px-4 py-3.5">Trạng thái</th>
                  <th className="px-4 py-3.5">Thời gian ghi nhận</th>
                  <th className="px-4 py-3.5 text-right">Điều chỉnh thủ công</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.map((r, index) => {
                  const badge = getAttendanceStatusBadge(r.status);
                  const studentName = r.member.fullName || r.member.user?.fullName || r.record?.studentName || 'Sinh viên';
                  const studentCode = r.member.studentCode || r.member.user?.studentCode || r.record?.studentCode || '--';
                  const isInvalidStudent = studentName.startsWith('Sinh viên ') || studentCode.length > 15 || studentName === 'Sinh viên';
                  const studentGender = r.member.gender || r.member.user?.gender || (r.record as any)?.gender || 'Nam';
                  const studentBirth = r.member.dateOfBirth || r.member.user?.dateOfBirth || (r.record as any)?.dateOfBirth || '--';
                  const studentPhone = r.member.phone || r.member.user?.phone || (r.record as any)?.phone || '--';

                  return (
                    <tr key={r.member.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="px-3 py-3.5 text-center font-bold text-slate-400">
                        {index + 1}
                      </td>
                      <td className="px-4 py-3.5 font-mono font-bold text-indigo-600">
                        {studentCode}
                      </td>
                      <td className="px-4 py-3.5 font-semibold text-slate-800">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>{studentName}</span>
                          {isInvalidStudent && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                              Mã chưa xác định
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3.5">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          studentGender === 'Nữ'
                            ? 'bg-pink-50 text-pink-700 border border-pink-200'
                            : 'bg-blue-50 text-blue-700 border border-blue-200'
                        }`}>
                          {studentGender}
                        </span>
                      </td>
                      <td className="px-3 py-3.5 text-slate-600 font-medium">
                        {studentBirth}
                      </td>
                      <td className="px-3 py-3.5 font-mono text-slate-600">
                        {studentPhone}
                      </td>
                      <td className="px-4 py-3.5 text-slate-700 font-medium">
                        <span className="px-2 py-1 bg-slate-100 rounded-lg text-slate-700 text-[11px] font-semibold">
                          {classData?.className || classData?.classCode}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ' + badge.className}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-slate-500 font-mono">
                        {r.checkInTime ? formatDate(r.checkInTime, 'HH:mm:ss dd/MM') : '--'}
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1 bg-slate-50 p-1 rounded-xl border border-slate-200">
                          <button
                            onClick={() =>
                              handleManualChange(r.member.userId, studentCode, studentName, 'present')
                            }
                            className={'px-2 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ' + (
                              r.status === 'present'
                                ? 'bg-emerald-600 text-white shadow-xs'
                                : 'text-slate-600 hover:text-emerald-700'
                            )}
                          >
                            Có mặt
                          </button>
                          <button
                            onClick={() =>
                              handleManualChange(r.member.userId, studentCode, studentName, 'late')
                            }
                            className={'px-2 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ' + (
                              r.status === 'late'
                                ? 'bg-amber-600 text-white shadow-xs'
                                : 'text-slate-600 hover:text-amber-700'
                            )}
                          >
                            Trễ
                          </button>
                          <button
                            onClick={() =>
                              handleManualChange(r.member.userId, studentCode, studentName, 'excused')
                            }
                            className={'px-2 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ' + (
                              r.status === 'excused'
                                ? 'bg-blue-600 text-white shadow-xs'
                                : 'text-slate-600 hover:text-blue-700'
                            )}
                          >
                            Phép
                          </button>
                          <button
                            onClick={() =>
                              handleManualChange(r.member.userId, studentCode, studentName, 'absent')
                            }
                            className={'px-2 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ' + (
                              r.status === 'absent'
                                ? 'bg-rose-600 text-white shadow-xs'
                                : 'text-slate-600 hover:text-rose-700'
                            )}
                          >
                            Vắng
                          </button>
                          {(r.record || isInvalidStudent) && (
                            <button
                              type="button"
                              onClick={() => handleDeleteRecord(r.record?.id, studentCode, r.member.id)}
                              className="px-1.5 py-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                              title="Xóa lượt điểm danh / bản ghi này"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
