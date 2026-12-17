import { NextResponse } from "next/server";

export function botRetired() {
  return NextResponse.json({ error: "Tính năng bot đã ngừng hoạt động." }, {
    status: 410, headers: { "Cache-Control": "no-store" },
  });
}
