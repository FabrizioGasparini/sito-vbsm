import { NextResponse } from "next/server";
import { getCalendar } from "@/lib/fipav-calendar";

export async function GET() {
  try {
    return NextResponse.json(await getCalendar(), { status: 200, headers: corsHeaders });
  } catch (err) {
    console.error("❌ Errore API FIPAV:", err);
    return NextResponse.json({ error: "Error fetching championships" }, { status: 500 });
  }
}

const corsHeaders = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "https://volleyballsanmartino.it",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Credentials": "true",
};
