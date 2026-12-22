"use client";

import { ArrowRight, CheckCircle2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useAdminPreferences } from "../AdminPreferences";
import { Card, endpoint, maskPhone, request, Status, Switch } from "./Profile";
import s from "./settings.module.css";

type Device = { current: boolean; label: string; expiresAt: string };

export default function Security({ close }: { close: () => void }) {
  const { preferences } = useAdminPreferences();
  const [devices, setDevices] = useState<Device[]>();
  const [password, setPassword] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const longEnough = password.length >= 10;
  const complete = /\d/.test(password) && /[^\p{L}\p{N}\s]/u.test(password);
  const strength = !password ? 0 : 1 + Number(longEnough) + Number(complete) + Number(password.length >= 16);
  useEffect(() => {
    const controller = new AbortController();
    void request<{ devices: Device[] }>(endpoint + "?view=security", undefined, controller.signal)
      .then(data => setDevices(data.devices))
      .catch(problem => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, []);
  async function perform(action: object, completed: () => void, message: string) {
    setBusy(true); setNotice(""); setError("");
    try { await request(endpoint, action); completed(); setNotice(message); }
    catch (problem) { setError((problem as Error).message); }
    finally { setBusy(false); }
  }
  function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (data.get("next") !== data.get("confirm")) { setError("New passwords do not match."); return; }
    if (!longEnough || !complete || password.trim() !== password) { setError("Check the password requirements."); return; }
    void perform({ action: "password", current: data.get("current"), next: password }, () => {
      form.reset(); setPassword(""); setDevices(rows => rows?.filter(row => row.current));
    }, "Password updated.");
  }

  return <form onSubmit={update}>
    <div className={s.securityColumns}>
      <Card className={s.detailCard} title="Change password" description="Use a password you do not use anywhere else.">
        <label className={s.field}>Current password<input type="password" name="current" autoComplete="current-password" required maxLength={256} /></label>
        <label className={s.field}>New password<input type="password" name="next" autoComplete="new-password" required maxLength={128}
          value={password} onChange={event => setPassword(event.target.value)} /></label>
        <div className={s.strength} aria-hidden="true">{[1, 2, 3, 4].map(segment => <i key={segment} data-filled={strength >= segment} />)}</div>
        {password && <p className={longEnough && complete ? s.positive : ""}>{longEnough && complete ? "Strong password" : "Add length, a number and a symbol"}</p>}
        <ul className={s.checklist}>{[[longEnough, "At least 10 characters"], [complete, "A number and a symbol"], [false, "Different from your last 3 passwords"]].map(([passed, label]) =>
          <li key={String(label)}>{passed ? <CheckCircle2 size={16} aria-label="Requirement met" /> : <span aria-hidden="true">○</span>}{label}</li>)}</ul>
        <label className={s.field}>Confirm new password<input type="password" name="confirm" autoComplete="new-password" required maxLength={128} /></label>
      </Card>
      <div className={s.stack}>
        <Card className={s.detailCard} title="Two-step verification" description="Ask for a code each time you sign in.">
          <Switch label="Two-step verification" help="On · Work email · Required for administrators" checked disabled />
          <fieldset className={s.methods}><legend>Verification method</legend>
            <label><input type="radio" name="method" checked readOnly /><span><strong>Work email</strong><small>Codes sent to your verified work email</small></span></label>
            <label><input type="radio" name="method" disabled /><span><strong>Authenticator app</strong><small>Unavailable for this portal</small></span></label>
            <label><input type="radio" name="method" disabled /><span><strong>Text message</strong><small>{preferences.details.phone ? maskPhone(preferences.details.phone) + " · " : ""}Unavailable for this portal</small></span></label>
          </fieldset>
        </Card>
        <Card className={s.detailCard} title="Signed-in devices">
          {!devices && <p role="status">Loading devices…</p>}
          {devices?.map((device, index) => <div className={s.row} key={index}>
            <span><strong>{device.label}</strong><small>{device.current ? "Active now" : "Signed in"}</small></span>
            {device.current && <span className={s.badge}>This device</span>}
          </div>)}
          <div className={s.cardFoot}>{confirm ? <div className={s.inline}>
            <button className={s.pill} type="button" disabled={busy} onClick={() => setConfirm(false)}>Cancel sign-out</button>
            <button className={s.primary} type="button" disabled={busy} onClick={() => void perform({ action: "sessions" }, () => {
              setConfirm(false); setDevices(rows => rows?.filter(row => row.current));
            }, "Other devices signed out.")}>Confirm sign-out</button>
          </div> : <button type="button" className={s.textButton + " " + s.underlined} disabled={busy || !devices?.some(device => !device.current)}
            onClick={() => setConfirm(true)}>Sign out of other devices <ArrowRight size={16} /></button>}</div>
        </Card>
      </div>
    </div>
    <Status notice={notice} error={error} />
    <div className={s.actions}><button className={s.pill} type="button" disabled={busy} onClick={close}>Cancel</button>
      <button className={s.primary} disabled={busy}>{busy ? "Updating…" : "Update password"}</button></div>
  </form>;
}
