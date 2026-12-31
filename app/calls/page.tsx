"use client";
import StaffPage from "@/components/StaffPage";
import CallDashboard from "./CallDashboard";

export default function CallsPage() {
  return <StaffPage>{(clinic) => <CallDashboard clinic={clinic} />}</StaffPage>;
}
