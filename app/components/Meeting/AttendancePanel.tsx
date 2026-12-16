import type { ParticipantSummary } from "@/app/lib/reports/participant-report";

const clock = new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function duration(seconds: number) {
  const total = Math.floor(seconds);
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
}

export default function AttendancePanel({ rows, totalComments }: { rows: ParticipantSummary[]; totalComments: number }) {
  const unattributedComments = totalComments - rows.reduce((sum, row) => sum + row.commentCount, 0);
  return (
    <section aria-label="Thời gian tham gia" className="p-4 md:p-6">
      <h2 className="font-semibold text-slate-900">Thời gian tham gia</h2>
      <p className="mt-1 text-sm text-slate-600">Thời lượng ước tính từ các lần quan sát trong Meet cách nhau khoảng 5 giây. Các khoảng mất dữ liệu không được cộng. Thời lượng phát biểu tính từ đoạn lời nói đã gắn được với người tham gia.</p>
      {rows.length > 0 && unattributedComments > 0 && (
        <p className="mt-1 text-sm text-slate-600">{unattributedComments} bình luận chưa ghép được với danh sách người tham gia.</p>
      )}
      {!rows.length ? <p className="mt-4 text-sm text-slate-500">Chưa có dữ liệu người tham gia cho cuộc họp này.</p> : (
        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2">Người tham gia</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2">Có mặt (giờ:phút:giây)</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2">Thấy lần đầu</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2">Thấy lần cuối</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2 text-right">Bình luận</th>
                <th scope="col" className="whitespace-nowrap px-3 py-2">Phát biểu</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {rows.map(({ name, observedSeconds, firstSeen, lastSeen, commentCount, speakingSeconds }, index) => (
                <tr key={index}>
                  <th scope="row" className="px-3 py-2 font-medium text-slate-900">{name}</th>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{observedSeconds === null ? "Không có dữ liệu" : duration(observedSeconds)}</td>
                  <td className="px-3 py-2 tabular-nums">{firstSeen === undefined ? "—" : clock.format(firstSeen)}</td>
                  <td className="px-3 py-2 tabular-nums">{lastSeen === undefined ? "—" : clock.format(lastSeen)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{commentCount}</td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{speakingSeconds === null ? "Chưa xác định" : duration(speakingSeconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
