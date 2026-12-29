import {
  createClinicInvitation,
  listClinicInvitations,
  revokeClinicInvitation,
} from "@/lib.staff-api";

export const GET = listClinicInvitations;
export const POST = createClinicInvitation;
export const DELETE = revokeClinicInvitation;
