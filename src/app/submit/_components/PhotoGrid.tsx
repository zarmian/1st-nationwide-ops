"use client";

import { useEffect, useRef, useState } from "react";
import {
  isPendingFile,
  newPendingId,
  type PendingFile,
  type PhotoValue,
  type SentPhoto,
} from "../_lib/pendingFiles";

/** A photo already sent, as the server stores it. */
export type Photo = SentPhoto;

/**
 * The report form's photos. Taking one keeps it on the phone — nothing is
 * sent until the officer presses Submit (sites often have no signal; see
 * _lib/sendPendingFiles.ts) — so adding photos works anywhere.
 */
export function PhotoGrid({
  value,
  onChange,
  maxCount,
  onAdded,
}: {
  value: PhotoValue[];
  onChange: (photos: PhotoValue[]) => void;
  maxCount: number;
  /** Called after photos are added — the form notes where the phone is. */
  onAdded?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Previews for photos still on the phone, made once each and freed when
  // the photo goes or the form closes.
  const previews = useRef(new Map<string, string>());
  useEffect(() => {
    const map = previews.current;
    return () => {
      for (const url of map.values()) URL.revokeObjectURL(url);
      map.clear();
    };
  }, []);

  function previewOf(p: PhotoValue): string {
    if (!isPendingFile(p)) return p.url;
    let url = previews.current.get(p.pendingId);
    if (!url) {
      url = URL.createObjectURL(p.blob);
      previews.current.set(p.pendingId, url);
    }
    return url;
  }

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;

    const remaining = maxCount - value.length;
    if (remaining <= 0) {
      setError(`You can attach at most ${maxCount} photo${maxCount === 1 ? "" : "s"}.`);
      return;
    }
    const toAdd = files.slice(0, remaining);
    const skipped = files.length - toAdd.length;
    setBusy(true);
    setError(skipped > 0 ? `Only ${remaining} more photo${remaining === 1 ? "" : "s"} allowed — skipped ${skipped}.` : null);
    const added: PendingFile[] = [];
    for (const file of toAdd) {
      try {
        // Copied into memory now: a camera photo's file can stop being
        // readable later on some phones, long before Submit.
        const blob = new Blob([await file.arrayBuffer()], { type: file.type || "image/jpeg" });
        added.push({ pendingId: newPendingId(), blob, name: file.name || "photo.jpg" });
      } catch {
        setError(`Couldn't read ${file.name || "that photo"} — take it again.`);
      }
    }
    setBusy(false);
    if (added.length) {
      onChange([...value, ...added]);
      onAdded?.();
    }
  }

  function remove(idx: number) {
    const p = value[idx];
    if (p && isPendingFile(p)) {
      const url = previews.current.get(p.pendingId);
      if (url) URL.revokeObjectURL(url);
      previews.current.delete(p.pendingId);
    }
    onChange(value.filter((_, i) => i !== idx));
  }

  const waiting = value.filter(isPendingFile).length;

  return (
    <div className="card p-3 space-y-3">
      {value.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {value.map((p, i) => (
            <div key={isPendingFile(p) ? p.pendingId : p.url} className="relative aspect-square">
              {/* eslint-disable-next-line @next/next/no-img-element -- a local preview (blob: URL) */}
              <img
                src={previewOf(p)}
                alt={p.name ?? `Photo ${i + 1}`}
                width={200}
                height={200}
                className="w-full h-full object-cover rounded-lg border border-slate-200"
              />
              <button
                type="button"
                onClick={() => remove(i)}
                className="absolute top-1 right-1 bg-white/90 rounded-full w-9 h-9 grid place-items-center text-red-600 text-base shadow"
                aria-label={`Remove photo ${i + 1}`}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {waiting > 0 && (
        <p className="text-xs text-slate-500">
          {waiting === 1 ? "This photo is" : `These ${waiting} photos are`} saved on this phone and sent when you
          press Submit, so no signal is needed now.
        </p>
      )}

      {value.length < maxCount && (
        <>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            capture="environment"
            onChange={onPick}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="btn-secondary text-sm w-full"
            disabled={busy}
          >
            {busy
              ? "Adding…"
              : value.length === 0
                ? `Add photos (up to ${maxCount})`
                : `Add another (${value.length} / ${maxCount})`}
          </button>
        </>
      )}

      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
    </div>
  );
}
