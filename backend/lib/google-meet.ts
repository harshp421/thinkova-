import { meetingLink } from "@shared/lib/class-session-schema";

const api = "https://meet.googleapis.com/v2";
const spaceName = /^spaces\/[A-Za-z0-9_-]{1,128}$/;

function credentials() {
  const clientId = process.env.GOOGLE_MEET_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_MEET_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GOOGLE_MEET_REFRESH_TOKEN?.trim();
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

export function googleMeetConfigured() {
  return Boolean(credentials());
}

async function accessToken() {
  const client = credentials();
  if (!client) throw Error("Google Meet organizer is unavailable.");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: client.clientId, client_secret: client.clientSecret,
      refresh_token: client.refreshToken, grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(8000), redirect: "error",
  });
  if (!response.ok) throw Error("Google Meet organizer authorization failed.");
  const data = await response.json();
  if (typeof data.access_token !== "string" || !data.access_token) throw Error("Google Meet organizer authorization failed.");
  return data.access_token as string;
}

async function meetRequest(path: string, token: string, method: "POST" | "PATCH", body?: object) {
  const response = await fetch(`${api}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(8000), redirect: "error",
  });
  if (!response.ok) throw Error("Google Meet did not accept the class update.");
  return response;
}

export async function createGoogleMeet() {
  const response = await meetRequest("spaces", await accessToken(), "POST", {
    config: { accessType: "RESTRICTED", entryPointAccess: "ALL" },
  });
  const data = await response.json();
  const link = typeof data.meetingUri === "string" ? meetingLink(data.meetingUri) : null;
  if (typeof data.name !== "string" || !spaceName.test(data.name) || link?.provider !== "Google Meet")
    throw Error("Google Meet returned an invalid room.");
  return { name: data.name as string, meetingUrl: link.meetingUrl };
}

export async function closeGoogleMeet(name: string) {
  if (!spaceName.test(name)) throw Error("Google Meet room is invalid.");
  const token = await accessToken();
  const locked = await meetRequest(`${name}?updateMask=config.entryPointAccess`, token, "PATCH", {
    config: { entryPointAccess: "CREATOR_APP_ONLY" },
  });
  if ((await locked.json()).config?.entryPointAccess !== "CREATOR_APP_ONLY")
    throw Error("Google Meet did not confirm that public entry was disabled.");
  await meetRequest(`${name}:endActiveConference`, token, "POST");
}
