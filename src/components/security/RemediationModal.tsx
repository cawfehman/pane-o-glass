"use client";

import React, { useState } from "react";
import { X, Save, CheckCircle2, Clock, ShieldAlert, AlertTriangle, Ban } from "lucide-react";

export type RemediationStatus = "OPEN" | "IN_PROGRESS" | "ACCEPTED_RISK" | "VERIFIED_REMEDIATED" | "REGRESSED";

export function remediationBadgeMeta(status?: string | null): { label: string; cls: string } {
    switch (String(status || "OPEN").toUpperCase()) {
        case "IN_PROGRESS":
            return { label: "In Progress", cls: "bg-sky-500/20 text-sky-300 border-sky-500/40" };
        case "ACCEPTED_RISK":
            return { label: "Accepted Risk", cls: "bg-violet-500/20 text-violet-300 border-violet-500/40" };
        case "VERIFIED_REMEDIATED":
            return { label: "Verified", cls: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40" };
        case "REGRESSED":
            return { label: "Regressed", cls: "bg-rose-600/30 text-rose-200 border-rose-500/60" };
        default:
            return { label: "Open", cls: "bg-slate-800 text-slate-300 border-slate-700" };
    }
}

interface RemediationModalProps {
    finding: any;
    entityType?: "finding" | "cert";
    onClose: () => void;
    onSaved: (updated: {
        findingKey: string;
        remediationStatus: RemediationStatus;
        owner: string | null;
        ticketRef: string | null;
        remediationNotes: string | null;
        statusUpdatedBy: string | null;
        statusUpdatedAt: string | null;
    }) => void;
}

export function RemediationModal({ finding, entityType = "finding", onClose, onSaved }: RemediationModalProps) {
    const [status, setStatus] = useState<RemediationStatus>((finding?.remediationStatus || "OPEN") as RemediationStatus);
    const [owner, setOwner] = useState<string>(finding?.owner || "");
    const [ticketRef, setTicketRef] = useState<string>(finding?.ticketRef || "");
    const [notes, setNotes] = useState<string>(finding?.remediationNotes || "");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        setError(null);
        try {
            const res = await fetch("/api/security/protocol-hygiene", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    entityType,
                    findingKey: finding.key,
                    remediationStatus: status,
                    owner: owner.trim() || null,
                    ticketRef: ticketRef.trim() || null,
                    remediationNotes: notes.trim() || null
                })
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Failed to save remediation status");
            onSaved(json);
            onClose();
        } catch (err: any) {
            setError(err.message || "Save failed");
        } finally {
            setSaving(false);
        }
    };

    const targetLabel = finding?.commonName || finding?.sni || finding?.username || finding?.destHostname || `${finding?.destIp || finding?.srcIp}:${finding?.destPort || ""}`;

    return (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
            <div
                className="w-full max-w-lg rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl overflow-hidden"
                onClick={e => e.stopPropagation()}
            >
                <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
                    <div className="min-w-0">
                        <h3 className="text-sm font-bold text-white">Remediation Tracking</h3>
                        <p className="text-xs font-mono text-sky-300 truncate mt-0.5" title={targetLabel}>{targetLabel}</p>
                    </div>
                    <button type="button" onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer">
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <form onSubmit={handleSave} className="p-5 space-y-4">
                    <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                            Workflow Status
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                            {([
                                { id: "OPEN", label: "Open", icon: <ShieldAlert className="w-3.5 h-3.5" /> },
                                { id: "IN_PROGRESS", label: "In Progress", icon: <Clock className="w-3.5 h-3.5" /> },
                                { id: "VERIFIED_REMEDIATED", label: "Verified Remediated", icon: <CheckCircle2 className="w-3.5 h-3.5" /> },
                                { id: "ACCEPTED_RISK", label: "Accepted Risk", icon: <Ban className="w-3.5 h-3.5" /> }
                            ] as const).map(opt => (
                                <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setStatus(opt.id)}
                                    className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
                                        status === opt.id
                                            ? "bg-sky-500/20 text-sky-200 border-sky-400"
                                            : "bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200"
                                    }`}
                                >
                                    {opt.icon}
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1.5">
                            Findings marked <strong className="text-slate-300">In Progress</strong> auto-promote to{" "}
                            <strong className="text-emerald-400">Verified</strong> after 14 quiet days, and auto-flag{" "}
                            <strong className="text-rose-400">Regressed</strong> if seen on the wire again.
                        </p>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                                Owner / Team
                            </label>
                            <input
                                type="text"
                                value={owner}
                                onChange={e => setOwner(e.target.value)}
                                placeholder="e.g. Windows Eng / Clinical IT"
                                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                            />
                        </div>
                        <div>
                            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                                Ticket / Change #
                            </label>
                            <input
                                type="text"
                                value={ticketRef}
                                onChange={e => setTicketRef(e.target.value)}
                                placeholder="e.g. CHG0041290 / INC..."
                                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                            Remediation Notes
                        </label>
                        <textarea
                            rows={3}
                            value={notes}
                            onChange={e => setNotes(e.target.value)}
                            placeholder="Upgrade path, vendor limitation, maintenance window, or compensating control..."
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500 resize-none"
                        />
                    </div>

                    {error && (
                        <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>{error}</span>
                        </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={saving}
                            className="px-4 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                        >
                            <Save className="w-3.5 h-3.5" />
                            {saving ? "Saving..." : "Save Status"}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
