import { attendanceIntervals } from "@/app/lib/attendance";
import type { Meeting } from "@/app/lib/db";

const clock = new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function duration(seconds: number) {
  const total = Math.floor(seconds);
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
}

export default function AttendancePanel({ meeting }: { meeting: Meeting }) {
  const rows = attendanceIntervals(meeting.participants ?? [], meeting.attendanceObservations ?? []);
  rows.sort((a, b) => (a.participant.displayName || a.participant.name)
    .localeCompare(b.participant.displayName || b.participant.name, "vi"));

  return (
    <section aria-label="Thời gian tham gia" className="p-4 md:p-6">
      <h2 className="font-semibold text-slate-900">Thời gian tham gia</h2>
      <p className="mt-1 text-sm text-slate-600">Thời lượng ước tính từ các lần quan sát trong Meet cách nhau khoảng 5 giây. Các khoảng mất dữ liệu không được cộng.</p>
      {!rows.length ? <p className="mt-4 text-sm text-slate-500">Chưa có dữ liệu người tham gia cho cuộc họp này.</p> : (
        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2">Người tham gia</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2">Có mặt (giờ:phút:giây)</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2">Thấy lần đầu</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2">Thấy lần cuối</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {rows.map(({ key, participant, intervals, observedSeconds }) => (
                <tr key={key}>
                  <th scope="row" className="px-3 py-2 font-medium text-slate-900">{participant.displayName || participant.name}</th>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{observedSeconds === null ? "Không có dữ liệu" : duration(observedSeconds)}</td>
                  <td className="px-3 py-2 tabular-nums">{intervals[0] ? clock.format(intervals[0].start) : "—"}</td>
                  <td className="px-3 py-2 tabular-nums">{intervals.length ? clock.format(intervals[intervals.length - 1].lastSeen) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
