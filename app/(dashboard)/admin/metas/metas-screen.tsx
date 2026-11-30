"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { METAS_REFETCH_MIN_GAP_MS } from "@/lib/constants";
import {
  loadMonthAchievementsAction,
  saveThresholdsAction,
  type AdminMetasData,
  type MetaGoalView,
  type MetaHistoryRow,
  type MetaMonthOption,
  type MetaVendorView,
} from "@/lib/actions/admin-metas";
import {
  EDITABLE_GOAL_METRICS,
  metricsForSubject,
  monthAchievementKey,
  type GoalSubject,
  GOAL_METRIC_LABELS,
  formatGoalValue,
  type GoalMetric,
} from "@/lib/metas/schema";
import { computeGoalPct, type GoalThresholds } from "@/lib/metas/semaphore";
import type { UUID } from "@/lib/types/database";
import { GoalProgressBar } from "@/components/metas/goal-progress-bar";
import { GoalEditModal } from "./goal-edit-modal";
import { MonthCloseRate } from "./close-rate-section";
import { AmountBreakdownModal } from "./amount-breakdown-modal";

interface Props {
  initialData: AdminMetasData;
}

interface Subject {
  key: string; // "team" | "organic" | membershipId
  subject: GoalSubject;
  advisorMembershipId: UUID | null;
  label: string;
}

/** Clave de lookup de una meta por sujeto + métrica. */
/**
 * Clave de celda. Incluye el SUJETO porque equipo y venta orgánica comparten
 * `advisorMembershipId === null` (0051): sin él, ambas colapsarían en la misma
 * celda y una pisaría a la otra en la grilla.
 */
function goalKey(
  subject: GoalSubject,
  advisorMembershipId: UUID | null,
  metric: GoalMetric,
): string {
  return `${subject}:${advisorMembershipId ?? "-"}:${metric}`;
}

export function MetasScreen({ initialData }: Props) {
  const [goals, setGoals] = useState<MetaGoalView[]>(initialData.goals);
  const [thresholds, setThresholds] = useState<GoalThresholds>(initialData.thresholds);
  const [banner, setBanner] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [modal, setModal] = useState<{
    metric: GoalMetric;
    subject: GoalSubject;
    advisorMembershipId: UUID | null;
    subjectLabel: string;
    existing: MetaGoalView | null;
  } | null>(null);

  const subjects: Subject[] = useMemo(
    () => [
      { key: "team", subject: "team" as const, advisorMembershipId: null, label: "Equipo (general)" },
      // La venta que entra sola por la tienda online. Va junto a los vendedores
      // porque es una CUBETA MÁS del reparto de la meta mensual, no un total.
      {
        key: "organic",
        subject: "organic" as const,
        advisorMembershipId: null,
        label: "Venta orgánica (tienda online)",
      },
      ...initialData.vendors.map((v) => ({
        key: v.membershipId,
        subject: "advisor" as const,
        advisorMembershipId: v.membershipId,
        label: v.name,
      })),
    ],
    [initialData.vendors],
  );

  const goalByKey = useMemo(() => {
    const m = new Map<string, MetaGoalView>();
    for (const g of goals) m.set(goalKey(g.subject, g.advisorMembershipId, g.metric), g);
    return m;
  }, [goals]);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Metas</h1>
        <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
          Define las metas mensuales del equipo y de cada vendedor, y los umbrales del semáforo. El
          avance se mide sobre el mes en curso y se reinicia el día 1.
        </p>
      </header>

      {banner && (
        <div
          className={[
            "rounded-xl px-4 py-2.5 text-sm font-medium",
            banner.tone === "error"
              ? "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
              : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
          ].join(" ")}
        >
          {banner.text}
        </div>
      )}

      <ThresholdsCard
        thresholds={thresholds}
        onSaved={(t) => {
          setThresholds(t);
          setBanner({ tone: "success", text: "Umbrales guardados." });
        }}
        onError={(text) => setBanner({ tone: "error", text })}
      />

      {/* Metas por sujeto + métrica */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
          Metas mensuales
        </h2>
        <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
          Toca una celda para definir o editar el objetivo. La meta de equipo se compara contra los
          totales de la operación; cada vendedor contra lo suyo. Las cotizaciones y el % de cierre
          no se capturan: se calculan solos en &quot;Avance por mes&quot;.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left dark:border-slate-700">
                <th className="py-2 pr-3 font-medium text-slate-500 dark:text-slate-400">Sujeto</th>
                {EDITABLE_GOAL_METRICS.map((m) => (
                  <th key={m} className="px-3 py-2 font-medium text-slate-500 dark:text-slate-400">
                    {GOAL_METRIC_LABELS[m]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {subjects.map((s) => (
                <tr key={s.key} className="border-b border-slate-100 last:border-0 dark:border-slate-700/50">
                  <td className="py-2 pr-3 font-medium text-slate-700 dark:text-slate-200">{s.label}</td>
                  {EDITABLE_GOAL_METRICS.map((m) => {
                    // La venta orgánica solo admite monto: no lleva cotización
                    // enviada ni oportunidad trabajada (CHECK en 0051). La celda
                    // se deshabilita en vez de ofrecer algo que la BD rechaza.
                    const allowed = metricsForSubject(s.subject).includes(m);
                    if (!allowed) {
                      return (
                        <td key={m} className="px-3 py-2">
                          <span
                            className="text-xs text-slate-400 dark:text-slate-600"
                            title="La venta orgánica solo se mide en monto."
                          >
                            —
                          </span>
                        </td>
                      );
                    }
                    const g = goalByKey.get(goalKey(s.subject, s.advisorMembershipId, m)) ?? null;
                    return (
                      <td key={m} className="px-3 py-2">
                        <GoalCell
                          goal={g}
                          metric={m}
                          onClick={() =>
                            setModal({
                              metric: m,
                              subject: s.subject,
                              advisorMembershipId: s.advisorMembershipId,
                              subjectLabel: s.label,
                              existing: g,
                            })
                          }
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <HistorySection
        history={initialData.history}
        months={initialData.months}
        currentCloseRates={initialData.currentCloseRates}
        thresholds={thresholds}
        vendors={initialData.vendors}
      />

      {modal && (
        <GoalEditModal
          open
          metric={modal.metric}
          subject={modal.subject}
          subjectLabel={modal.subjectLabel}
          advisorMembershipId={modal.advisorMembershipId}
          existing={modal.existing}
          onClose={() => setModal(null)}
          onSaved={(next) => {
            setGoals(next);
            setBanner({ tone: "success", text: "Meta guardada." });
          }}
        />
      )}
    </div>
  );
}

function GoalCell({
  goal,
  metric,
  onClick,
}: {
  goal: MetaGoalView | null;
  metric: GoalMetric;
  onClick: () => void;
}) {
  if (!goal) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="rounded-lg border border-dashed border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-400 transition-colors hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-600 dark:hover:border-indigo-500"
      >
        + Definir
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2 rounded-lg px-2.5 py-1 text-sm transition-colors hover:bg-slate-100 dark:hover:bg-slate-700/60"
    >
      <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">
        {formatGoalValue(metric, goal.targetValue)}
      </span>
      <span
        className={[
          "rounded-full px-1.5 py-0.5 text-[10px] font-medium",
          goal.isActive
            ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
            : "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-400",
        ].join(" ")}
      >
        {goal.isActive ? "activa" : "inactiva"}
      </span>
    </button>
  );
}

function ThresholdsCard({
  thresholds,
  onSaved,
  onError,
}: {
  thresholds: GoalThresholds;
  onSaved: (t: GoalThresholds) => void;
  onError: (text: string) => void;
}) {
  const [green, setGreen] = useState(String(thresholds.greenPct));
  const [yellow, setYellow] = useState(String(thresholds.yellowPct));
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    const res = await saveThresholdsAction({ greenPct: green, yellowPct: yellow });
    setSaving(false);
    if (!res.ok) {
      onError(res.message);
      return;
    }
    setGreen(String(res.thresholds.greenPct));
    setYellow(String(res.thresholds.yellowPct));
    onSaved(res.thresholds);
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
        Umbrales del semáforo
      </h2>
      <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
        Porcentajes de avance donde la barra cambia de color. Aplican igual a todas las metas; el %
        de cierre no usa semáforo porque no tiene objetivo.
        Superar el 100% siempre es dorado.
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <label className="text-sm">
          <span className="block font-medium text-slate-700 dark:text-slate-200">Verde desde (%)</span>
          <input
            type="number"
            min={0}
            max={100}
            value={green}
            onChange={(e) => setGreen(e.target.value)}
            className="mt-1 w-28 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
          />
        </label>
        <label className="text-sm">
          <span className="block font-medium text-slate-700 dark:text-slate-200">Amarillo desde (%)</span>
          <input
            type="number"
            min={0}
            max={100}
            value={yellow}
            onChange={(e) => setYellow(e.target.value)}
            className="mt-1 w-28 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
          />
        </label>
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 disabled:opacity-50"
        >
          {saving ? "Guardando…" : "Guardar umbrales"}
        </button>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
        <ZoneChip className="bg-rose-500" label={`Rojo <${thresholds.yellowPct}%`} />
        <ZoneChip
          className="bg-amber-400"
          label={`Amarillo ${thresholds.yellowPct}–${thresholds.greenPct - 1}%`}
        />
        <ZoneChip className="bg-emerald-500" label={`Verde ≥${thresholds.greenPct}%`} />
        <ZoneChip className="bg-gradient-to-r from-amber-300 to-amber-500" label="Dorado >100%" />
      </div>
    </section>
  );
}

function ZoneChip({ className, label }: { className: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2 py-1 font-medium text-slate-600 dark:bg-slate-700/60 dark:text-slate-300">
      <span className={`h-2.5 w-2.5 rounded-full ${className}`} />
      {label}
    </span>
  );
}

type MetaCloseRateRows = AdminMetasData["currentCloseRates"]["rows"];

const SUBJECT_ORDER: Record<GoalSubject, number> = { team: 0, organic: 1, advisor: 2 };

/**
 * Hora del reloj de quien mira la pantalla. Aquí SÍ es correcto el reloj del
 * navegador (y no la zona de la organización): lo que se comunica es "cuándo
 * pedí yo este número", no cuándo ocurrió un hecho del negocio.
 */
function formatClock(d: Date): string {
  return d.toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" });
}

function sortSubjects(a: MetaHistoryRow, b: MetaHistoryRow): number {
  // Equipo, luego venta orgánica, luego vendedores por nombre — el mismo orden
  // en que se reparte la meta mensual.
  const d = SUBJECT_ORDER[a.subject] - SUBJECT_ORDER[b.subject];
  return d !== 0 ? d : a.advisorName.localeCompare(b.advisorName);
}

function HistorySection({
  history,
  months,
  currentCloseRates,
  thresholds,
  vendors,
}: {
  vendors: MetaVendorView[];
  history: MetaHistoryRow[];
  /** Meses a ofrecer (más reciente primero), aunque no tengan metas: el % de cierre siempre existe. */
  months: MetaMonthOption[];
  currentCloseRates: AdminMetasData["currentCloseRates"];
  thresholds: GoalThresholds;
}) {

  const byMonth = useMemo(() => {
    const map = new Map<string, MetaHistoryRow[]>();
    for (const r of history) {
      const arr = map.get(r.monthKey) ?? [];
      arr.push(r);
      map.set(r.monthKey, arr);
    }
    return map;
  }, [history]);

  // Default: abre el mes EN CURSO si tiene metas — es lo primero que se quiere
  // ver ("¿cómo vamos en septiembre?"). Los meses cerrados quedan colapsados:
  // con muchos meses, mostrarlos todos sería interminable.
  const [selected, setSelected] = useState<Set<string>>(() => {
    const current = months.find((m) => m.live);
    return current ? new Set([current.key]) : new Set();
  });

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
          Avance por mes
        </h2>
        {months.length > 0 && (
          <MonthSelect months={months} selected={selected} onToggle={toggle} />
        )}
      </div>

      {months.length === 0 ? (
        <p className="mt-3 text-sm text-slate-400 dark:text-slate-500">
          Aún no hay histórico. El resultado de cada meta se guarda automáticamente al cerrar el mes.
        </p>
      ) : selected.size === 0 ? (
        <p className="mt-3 text-sm text-slate-400 dark:text-slate-500">
          Selecciona uno o más meses para ver el histórico.
        </p>
      ) : (
        <div className="mt-4 space-y-7">
          {months
            .filter((m) => selected.has(m.key))
            .map((m) => (
              <MonthHistory
                key={m.key}
                monthKey={m.key}
                label={m.label}
                live={m.live}
                rows={byMonth.get(m.key) ?? []}
                closeRates={m.key === currentCloseRates.monthKey ? currentCloseRates.rows : null}
                thresholds={thresholds}
                vendors={vendors}
              />
            ))}
        </div>
      )}
    </section>
  );
}

function MonthSelect({
  months,
  selected,
  onToggle,
}: {
  months: { key: string; label: string }[];
  selected: Set<string>;
  onToggle: (key: string) => void;
}) {
  const count = selected.size;
  return (
    <details className="relative">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700/50">
        {count === 0 ? "Elegir meses" : `${count} ${count === 1 ? "mes" : "meses"}`}
        <span className="text-slate-400" aria-hidden>▾</span>
      </summary>
      <div className="absolute right-0 z-20 mt-1 max-h-64 w-52 overflow-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-800">
        {months.map((m) => (
          <label
            key={m.key}
            className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm capitalize text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-700/50"
          >
            <input
              type="checkbox"
              checked={selected.has(m.key)}
              onChange={() => onToggle(m.key)}
              className="accent-indigo-600"
            />
            {m.label}
          </label>
        ))}
      </div>
    </details>
  );
}

function MonthHistory({
  monthKey,
  label,
  live,
  rows,
  closeRates,
  thresholds,
  vendors,
}: {
  monthKey: string;
  label: string;
  live: boolean;
  /** Para nombrar a quien vendió sin tener meta. */
  vendors: MetaVendorView[];
  rows: MetaHistoryRow[];
  /** Ya calculado (mes en curso) o null para pedirlo al abrir. */
  closeRates: MetaCloseRateRows | null;
  thresholds: GoalThresholds;
}) {
  // Renglón de monto cuyo desglose de pedidos está abierto.
  const [breakdownRow, setBreakdownRow] = useState<MetaHistoryRow | null>(null);
  // Un mes CERRADO se recalcula de los pedidos en vez de leer la foto
  // congelada del día 1: para entonces hay ventas del mes que todavía no
  // terminaron de pagarse, y el snapshot las deja fuera. Sin esto la barra
  // contradecía a su propio "Ver pedidos", que siempre recalculó.
  const [fresh, setFresh] = useState<Record<string, number> | null>(null);
  /** Cuándo se trajo el número que está pintado (hora del navegador). */
  const [fetchedAt, setFetchedAt] = useState<Date | null>(null);
  const lastFetchRef = useRef(0);
  const cancelledRef = useRef(false);

  const refetch = useCallback(() => {
    lastFetchRef.current = Date.now();
    loadMonthAchievementsAction(monthKey)
      .then((res) => {
        if (cancelledRef.current || !res.ok) return;
        setFresh(res.achieved);
        setFetchedAt(new Date());
      })
      .catch(() => {
        // Si falla, se queda lo congelado: es preferible a vaciar la barra.
      });
  }, [monthKey]);

  useEffect(() => {
    cancelledRef.current = false;
    setFresh(null);
    setFetchedAt(null);
    refetch();
    return () => {
      cancelledRef.current = true;
    };
  }, [monthKey, refetch]);

  // Al VOLVER a la pestaña se vuelve a pedir el logrado. Sin temporizador a
  // propósito: la venta de hoy entra por webhook en cualquier momento, pero
  // nadie mira una meta mensual segundo a segundo — y un `setInterval` sobre
  // una server action es lo que agotó el CPU de Vercel.
  useEffect(() => {
    const onVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (Date.now() - lastFetchRef.current < METAS_REFETCH_MIN_GAP_MS) return;
      refetch();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refetch]);

  /**
   * Sujetos que VENDIERON pero no tienen meta (la dirección, un vendedor sin
   * objetivo capturado). Sin esto no aparecen en ningún lado de esta pantalla
   * —las filas salen de las metas— y su venta se vuelve invisible aunque sí
   * sume al equipo. Van sin barra ni porcentaje: no hay objetivo contra el
   * cual medir, y pintar una barra al 0% sería mentir.
   */
  const sinMeta = useMemo<MetaHistoryRow[]>(() => {
    if (!fresh) return [];
    const yaTienenFila = new Set(
      rows
        .filter((r) => r.metric === "amount")
        .map((r) => monthAchievementKey(r.subject, r.advisorMembershipId, "amount")),
    );
    const out: MetaHistoryRow[] = [];
    const agregar = (subject: GoalSubject, advisorMembershipId: UUID | null, name: string) => {
      const key = monthAchievementKey(subject, advisorMembershipId, "amount");
      if (yaTienenFila.has(key)) return;
      const achieved = fresh[key] ?? 0;
      if (achieved <= 0) return;
      out.push({
        id: `sin-meta-${key}`,
        periodMonth: `${monthKey}-01`,
        monthKey,
        monthLabel: label,
        subject,
        advisorMembershipId,
        advisorName: name,
        live,
        metric: "amount",
        target: 0,
        achieved,
        pct: 0,
      });
    };
    agregar("team", null, "Equipo");
    agregar("organic", null, "Venta orgánica");
    for (const v of vendors) agregar("advisor", v.membershipId, v.name);
    return out;
  }, [fresh, rows, vendors, monthKey, label, live]);

  // Solo las métricas con datos en el mes, en el orden canónico.
  // "Monto vendido" se muestra aunque nadie tenga meta ese mes: puede haber
  // venta que enseñar (la dirección, un vendedor sin objetivo capturado).
  const metrics = EDITABLE_GOAL_METRICS.filter(
    (m) => rows.some((r) => r.metric === m) || (m === "amount" && sinMeta.length > 0),
  );

  /** Fila con el logrado de hoy cuando ya llegó el recálculo. */
  const withFreshAchieved = (r: MetaHistoryRow): MetaHistoryRow => {
    const value = fresh?.[monthAchievementKey(r.subject, r.advisorMembershipId, r.metric)];
    if (value === undefined || value === r.achieved) return r;
    // La META no se recalcula: es el objetivo que estaba puesto al cerrar.
    return { ...r, achieved: value, pct: computeGoalPct(value, r.target) ?? 0 };
  };
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold capitalize text-slate-700 dark:text-slate-200">
        {label}
      </h3>
      <p className="mb-3 text-xs text-slate-400 dark:text-slate-500">
        {live
          ? "Avance en tiempo real del mes en curso."
          : "Recalculado con los pedidos de hoy: una venta de este mes que terminó de pagarse después sí cuenta aquí. La meta es la que estaba puesta al cerrar."}
        {/* Un número viejo tiene que LEERSE viejo: sin esta hora, la barra y
            "Ver pedidos" parecen contradecirse cuando en realidad son de dos
            momentos distintos. */}
        {fetchedAt && <> · Actualizado {formatClock(fetchedAt)}</>}
      </p>
      <div className="space-y-5">
        <MonthCloseRate monthKey={monthKey} initialRows={closeRates} />
        {metrics.map((m) => {
          const subjectRows = rows
            .filter((r) => r.metric === m)
            .map(withFreshAchieved)
            .concat(m === "amount" ? sinMeta : [])
            .sort(sortSubjects);
          return (
            <div key={m}>
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                {GOAL_METRIC_LABELS[m]}
              </h4>
              <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
                {subjectRows.map((r) => (
                  <div key={r.id} className="space-y-1">
                    {r.target > 0 ? (
                      <GoalProgressBar
                        pct={r.pct}
                        thresholds={thresholds}
                        title={r.advisorName}
                        valueLabel={`${formatGoalValue(m, r.achieved)} / ${formatGoalValue(m, r.target)}`}
                        size="sm"
                        showStatus={false}
                      />
                    ) : (
                      // Vendió, pero no hay objetivo contra el cual medir.
                      <div className="space-y-0.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-sm font-medium text-slate-700 dark:text-slate-200">
                            {r.advisorName}
                          </span>
                          <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                            {formatGoalValue(m, r.achieved)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 dark:text-slate-500">
                          Sin meta asignada
                        </p>
                      </div>
                    )}
                    {m === "amount" && (
                      <button
                        type="button"
                        onClick={() => setBreakdownRow(r)}
                        className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        Ver pedidos
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {breakdownRow && (
        <AmountBreakdownModal
          monthKey={monthKey}
          monthLabel={label}
          row={breakdownRow}
          onClose={() => setBreakdownRow(null)}
        />
      )}
    </div>
  );
}
