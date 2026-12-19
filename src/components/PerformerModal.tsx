import { FormEvent, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  HIDDEN_STAT_KEYS,
  PHYSICAL_STATS_FIELDS,
  PROFILE_CAREER_FIELDS,
  normalizeStatForStorage,
} from '@/src/lib/performerStats';
import type {
  Performer,
  PerformerCreatePayload,
  PerformerUpdatePayload,
} from '@/src/types/api';

interface PerformerModalProps {
  open: boolean;
  editingPerformer: Performer | null;
  isSubmitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (payload: PerformerCreatePayload | PerformerUpdatePayload) => void;
}

export function PerformerModal({
  open,
  editingPerformer,
  isSubmitting,
  errorMessage,
  onClose,
  onSubmit,
}: PerformerModalProps) {
  const [name, setName] = useState('');
  const [aliasesRaw, setAliasesRaw] = useState('');
  const [babepediaUrl, setBabepediaUrl] = useState('');
  const [stashId, setStashId] = useState('');
  const [bio, setBio] = useState('');
  const [stats, setStats] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    if (editingPerformer) {
      setName(editingPerformer.name);
      setAliasesRaw(editingPerformer.aliases.join(', '));
      setBabepediaUrl(editingPerformer.babepedia_url ?? '');
      setStashId(editingPerformer.stash_id ?? '');
      setBio(editingPerformer.bio ?? '');
      const initialStats: Record<string, string> = {};
      for (const [k, v] of Object.entries(editingPerformer.metadata_json ?? {})) {
        if (!HIDDEN_STAT_KEYS.has(k) && v !== null && v !== undefined) {
          initialStats[k] = normalizeStatForStorage(k, String(v));
        }
      }
      setStats(initialStats);
    } else {
      setName('');
      setAliasesRaw('');
      setBabepediaUrl('');
      setStashId('');
      setBio('');
      setStats({});
    }
  }, [open, editingPerformer]);

  if (!open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleanedName = name.trim();
    if (!cleanedName) return;

    const aliases = aliasesRaw
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean);

    const metadata_json: Record<string, string> = {};
    for (const [k, v] of Object.entries(stats)) {
      if (HIDDEN_STAT_KEYS.has(k)) continue;
      const cleaned = normalizeStatForStorage(k, v);
      if (cleaned) metadata_json[k] = cleaned;
    }

    onSubmit({
      name: cleanedName,
      aliases,
      babepedia_url: babepediaUrl.trim() || null,
      stash_id: stashId.trim() || null,
      bio: bio.trim() || null,
      metadata_json,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={editingPerformer ? 'Edit Performer' : 'Add Performer'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-4 shrink-0">
          <h2 className="text-base font-semibold text-zinc-100">
            {editingPerformer ? 'Edit Performer' : 'Add Performer'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {errorMessage && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {errorMessage}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="performer-name"
                  className="block text-xs font-medium text-zinc-300"
                >
                  Name
                </label>
                <input
                  id="performer-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Clara Vance"
                  className="mt-1.5 h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="performer-aliases"
                  className="block text-xs font-medium text-zinc-300"
                >
                  Aliases &amp; Handles
                </label>
                <input
                  id="performer-aliases"
                  type="text"
                  value={aliasesRaw}
                  onChange={(e) => setAliasesRaw(e.target.value)}
                  placeholder="Comma-separated, e.g. @claravance, Clara V."
                  className="mt-1.5 h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="performer-babepedia"
                  className="block text-xs font-medium text-zinc-300"
                >
                  Babepedia URL
                </label>
                <input
                  id="performer-babepedia"
                  type="url"
                  value={babepediaUrl}
                  onChange={(e) => setBabepediaUrl(e.target.value)}
                  placeholder="https://www.babepedia.com/babe/..."
                  className="mt-1.5 h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="performer-stash"
                  className="block text-xs font-medium text-zinc-300"
                >
                  Stash / StashDB ID
                </label>
                <input
                  id="performer-stash"
                  type="text"
                  value={stashId}
                  onChange={(e) => setStashId(e.target.value)}
                  placeholder="Optional UUID"
                  className="mt-1.5 h-9 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="performer-bio"
                className="block text-xs font-medium text-zinc-300"
              >
                About / Bio
              </label>
              <textarea
                id="performer-bio"
                rows={3}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="About summary or biographical notes"
                className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-900 p-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none resize-y"
              />
            </div>

            {/* Profile & Career Stats */}
            <div className="space-y-2.5 border-t border-zinc-800/70 pt-4">
              <h3 className="text-xs font-medium text-zinc-400">
                Profile &amp; Career
              </h3>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {PROFILE_CAREER_FIELDS.map((field) => (
                  <div key={field.key}>
                    <label
                      htmlFor={`modal-stat-${field.key}`}
                      className="block text-[11px] text-zinc-500"
                    >
                      {field.label}
                    </label>
                    <input
                      id={`modal-stat-${field.key}`}
                      type="text"
                      value={stats[field.key] ?? ''}
                      onChange={(e) =>
                        setStats((prev) => ({
                          ...prev,
                          [field.key]: e.target.value,
                        }))
                      }
                      placeholder={field.placeholder}
                      className="mt-1 h-8 w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Physical & Measurements Stats */}
            <div className="space-y-2.5 border-t border-zinc-800/70 pt-4">
              <h3 className="text-xs font-medium text-zinc-400">
                Physical &amp; Measurements
              </h3>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {PHYSICAL_STATS_FIELDS.map((field) => (
                  <div key={field.key}>
                    <label
                      htmlFor={`modal-stat-${field.key}`}
                      className="block text-[11px] text-zinc-500"
                    >
                      {field.label}
                    </label>
                    <input
                      id={`modal-stat-${field.key}`}
                      type="text"
                      value={stats[field.key] ?? ''}
                      onChange={(e) =>
                        setStats((prev) => ({
                          ...prev,
                          [field.key]: e.target.value,
                        }))
                      }
                      placeholder={field.placeholder}
                      className="mt-1 h-8 w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-zinc-800/80 px-5 py-3.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !name.trim()}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
            >
              {isSubmitting
                ? 'Saving…'
                : editingPerformer
                  ? 'Save Changes'
                  : 'Create Performer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
