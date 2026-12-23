export interface Callback {
  id: string;
  schoolName: string;
  city: string;
  name: string;
  role: string;
  phone: string;
  email?: string;
}

export interface School {
  id: string;
  officialName: string;
  schoolUid: string;
  city: string;
  state: string;
  board: string;
  labCapacity: number;
  coordinatorName?: string;
  coordinatorPhone?: string;
  coordinatorEmail?: string;
}

export type Queue = "Callbacks" | "Pending approval" | "Active";
export type Entry = Callback | School;

async function request(path: string, method = "GET", body?: object) {
  const response = await fetch("/api/admin/" + path, {
    method, cache: "no-store", credentials: "same-origin",
    ...(method === "GET" ? { signal: AbortSignal.timeout(15000) } : {}),
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    if (response.status === 401 || response.status === 403) throw new Error("Sign in with a super-admin account to continue.");
    throw new Error(data?.error || "School service unavailable. Refresh and try again.");
  }
  return data;
}

export async function loadSchools(queue: Queue, cursor?: string): Promise<{ items: Entry[]; nextCursor?: string }> {
  const params = new URLSearchParams({ status: queue === "Active" ? "ACTIVE" : "PENDING", limit: "25" });
  if (cursor) params.set("cursor", cursor);
  const result = await request((queue === "Callbacks" ? "school-leads?" : "schools?") + params);
  if (!Array.isArray(result.items)) throw new Error("Invalid response from the school registry.");
  return result;
}

export async function registerSchool(lead: Callback, form: FormData) {
  const result = await request("schools", "POST", {
    leadId: lead.id, registrationKey: lead.id,
    officialName: lead.schoolName, city: lead.city, state: form.get("state"),
    board: form.get("board"), labCapacity: Number(form.get("capacity")),
    coordinatorName: lead.name, coordinatorPhone: lead.phone, coordinatorEmail: lead.email || undefined,
  });
  if (!result.success || !result.schoolUid || !result.id) throw new Error("Registration could not be confirmed. Refresh before retrying.");
  return result as { id: string; schoolUid: string };
}

export async function activateSchool(id: string) {
  const result = await request("schools", "PATCH", { id, status: "ACTIVE", expectedStatus: "PENDING" });
  if (!result.success || result.id !== id) throw new Error("Approval could not be confirmed. Refresh the queue.");
}
