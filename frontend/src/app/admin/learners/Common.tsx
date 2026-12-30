import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import type { Option } from "@shared/lib/admin-learners";
import s from "./learners.module.css";
export const api = "/api/admin/learners";
export async function request<T>(url: string, signal?: AbortSignal, body?: object): Promise<T> {
  const deadline = AbortSignal.timeout(15_000);
  const r = await fetch(api + url, {
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    ...(body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  if (r.status === 401) location.assign("/login-admin");
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "Could not load learners.");
  return data;
}
export function Badge({ value }: { value: string }) {
  return (
    <span className={s.badge} data-status={value}>
      {value}
    </span>
  );
}
export function Bar({ value }: { value: number | null }) {
  return (
    <div className={s.track}>
      <div style={{ width: (value || 0) + "%" }} />
    </div>
  );
}
export function Avatar({ name }: { name: string }) {
  return <span className={s.avatar}>{name[0]?.toUpperCase()}</span>;
}
export function Options({ items }: { items: Option[] }) {
  return (
    <>
      {items.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </>
  );
}
export function Modal({ title, close, children, className }: { title: string; close: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={className ? s.modal + " " + className : s.modal}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className={s.row}>
        <h2>{title}</h2>
        <button aria-label="Close" onClick={close}>
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
