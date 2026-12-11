"use client";

import dynamic from "next/dynamic";

export default dynamic(() => import("./MeetingDetail"), {
  ssr: false,
  loading: () => <p role="status" className="p-6 text-sm text-slate-500">Đang mở cuộc họp…</p>,
});
