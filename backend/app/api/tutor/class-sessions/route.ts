import { createTutorClass, listTutorClasses } from "@backend/lib/tutor-class-sessions";

export const runtime = "nodejs";
export const GET = listTutorClasses;
export const POST = createTutorClass;
