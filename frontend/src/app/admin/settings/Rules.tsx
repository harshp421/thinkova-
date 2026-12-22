"use client";

import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { ruleCards, type RuleSection, type RuleValues, type RuleSnapshot } from "@shared/lib/admin-settings";
import { useAdminFormat } from "../AdminPreferences";
import { Card, endpoint, request, Status, Switch } from "./Profile";
import s from "./settings.module.css";

const sections = {
  classes: "Classes and rescheduling",
  commerce: "Payments, refunds and certificates",
};
function display(value: string | boolean) { return typeof value === "boolean" ? value ? "On" : "Off" : value; }

export default function Rules({ section, open, team }: {
  section: RuleSection; open: (section: RuleSection) => void; team: () => void;
}) {
  const [snapshot, setSnapshot] = useState<RuleSnapshot>();
  const [draft, setDraft] = useState<RuleValues>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const { date } = useAdminFormat();
  const url = endpoint + "?view=rules&section=" + section;
  useEffect(() => {
    const controller = new AbortController();
    void request<RuleSnapshot>(url, undefined, controller.signal)
      .then(data => { setSnapshot(data); setDraft(data.values); })
      .catch(problem => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, [url]);
  function update(key: string, value: string | boolean) { setDraft(values => ({ ...values, [key]: value })); setNotice(""); }
  async function apply(save: boolean) {
    if (!snapshot && save) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const saved = save ? await request<RuleSnapshot>(endpoint, {
        action: "rules", section, revision: snapshot?.revision,
        values: Object.fromEntries(Object.entries(draft).filter(([key, value]) => snapshot?.values[key] !== value)),
      }) : await request<RuleSnapshot>(url);
      setSnapshot(saved); setDraft(saved.values);
      setNotice(save ? "Changes saved." : "Changes discarded.");
    } catch (problem) { setError((problem as Error).message); }
    finally { setBusy(false); }
  }

  return <>
    <nav className={s.ruleTabs} aria-label="Platform rule areas">{(Object.keys(sections) as RuleSection[]).map(key =>
      <button key={key} className={s.pill} type="button" aria-pressed={section === key} disabled={busy} onClick={() => open(key)}>{sections[key]}</button>)}</nav>
    <Status error={error} notice={notice} />
    {!snapshot && !error && <p role="status">Loading platform rules…</p>}
    {snapshot && <div className={s.ruleColumns}>
      <div className={s.stack}>{ruleCards[section].map(card => <Card className={s.ruleCard} title={card.title} description={card.description} key={card.title}>
        {card.fields.map(field => field.options ? <label className={s.row} key={field.key}>
          <span><strong>{field.label}</strong><small>{field.help}</small></span>
          <select value={String(draft[field.key])} disabled={busy || !snapshot.editable.includes(field.key)}
            onChange={event => update(field.key, event.target.value)}>{field.options.map(option => <option key={option}>{option}</option>)}</select>
        </label> : <Switch key={field.key} label={field.label} help={field.help} checked={draft[field.key] === true}
          disabled={busy || !snapshot.editable.includes(field.key)} onChange={value => update(field.key, value)} />)}
      </Card>)}
        <div className={s.actions}><button className={s.pill} disabled={busy} onClick={() => void apply(false)}>Discard changes</button>
          <button className={s.primary} disabled={busy || !snapshot.editable.length} onClick={() => void apply(true)}>Save changes</button></div>
      </div>
      <div className={s.stack}>
        <Card className={s.ruleSide} title="Who can change these rules">
          <p>{section === "classes" ? "Operations admins can edit these rules. Academic reviewers and Finance admins can view them." :
            "Finance admins can edit payment and refund rules. Academic reviewers can edit certificate rules."}</p>
          <button className={s.textButton} onClick={team}>Manage roles <ArrowRight size={16} /></button>
        </Card>
        <Card className={s.ruleSide} title="Recent changes">
          {snapshot.history.length ? snapshot.history.slice(0, 3).map((change, index) => <div className={s.change} key={index}>
            <strong>{change.label} changed from {display(change.before)} to {display(change.after)}</strong>
            <small>{change.actor} · {date(change.at, { day: "numeric", month: "short", year: "numeric" })}</small>
          </div>) : <p>No changes recorded yet.</p>}
        </Card>
      </div>
    </div>}
  </>;
}
