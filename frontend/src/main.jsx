import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft, ArrowRight, ChevronsLeft, ChevronsRight, LogOut, Moon, RefreshCw, Settings2, Sun, X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { migratePreferences, preference, savePreference, dateKey, dayBounds, format, monthBounds, readPanels, readRange, readSource, savePanels, saveRange, saveSource, shiftDay, shiftMonth, sourceForStation } from "./dates";
import { CollapsibleCard } from "./collapsible-card";
import { PowerChart, powerSeries } from "./power-chart";
import { historyCsv, historyParquet, downloadHistory } from "./history-export";
import { Weather } from "./weather";
import { EnergySummary, TariffContext } from "./energy-summary";
import { templates } from "./flow-templates";
import { EnergyFlow } from "./energy-flow";
import { EnergySankey } from "./energy-sankey";
import { appendDongleSample, DONGLE_LIVE_WINDOW_SECONDS, dongleLiveSeries } from "./live-series";
import { defaultLocale, LocaleContext, translate, useLocale } from "./locale";
import "./index.css";

const LIVE_HALF_WINDOW_SECONDS = 6 * 60 * 60;

async function api(path, { body, signal } = {}) {
  const response = await fetch(path, {
    signal,
    cache: "no-store",
    ...(body === undefined ? {} : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(result.error ?? `Request failed (${response.status})`), {
      status: response.status,
    });
  }
  return result;
}

function Login({ onLogin, onGuest, guestSession = false }) {
  const { t } = useLocale();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await api("/api/login", { body: Object.fromEntries(new FormData(event.currentTarget)) });
      await onLogin();
    } catch (error) {
      setMessage(error.status === 401 ? "Check your username and password." : error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mx-auto mt-10 w-full max-w-sm">
      <CardHeader><CardTitle><h2>{t("Sign in")}</h2></CardTitle></CardHeader>
      <CardContent>
        <form className="grid gap-4" onSubmit={submit}>
          <div className="grid gap-2">
            <Label htmlFor="user">{t("Username")}</Label>
            <Input id="user" name="user" autoComplete="username" required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">{t("Password")}</Label>
            <Input id="password" name="password" type="password" autoComplete="current-password" required />
          </div>
          {message && <Alert variant="destructive"><AlertDescription>{t(message)}</AlertDescription></Alert>}
          <Button disabled={busy}>{t(busy ? "Signing in…" : "Sign in")}</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={onGuest}>
            {t(guestSession ? "Back to dashboard" : "Continue as guest")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function IntervalStats({ title, stats, totals, selection, zone, error, live, latest, latestFetchedAt, open, onToggle, id }) {
  const { locale, t } = useLocale();
  const power = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const signedPower = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 3, signDisplay: "exceptZero",
  });
  const metrics = live ? [
    ["Production", latest?.production],
    ["Consumption", latest?.consumption],
    ["Delta", latest?.delta, true],
  ] : [
    ["Average production", stats?.average_production],
    ["Peak production", stats?.peak_production],
    ["Average consumption", stats?.average_consumption],
    ["Peak consumption", stats?.peak_consumption],
    ["Average delta", stats?.average_delta, true],
  ];
  const intervalLabel = selection?.map((stamp) => format(stamp, zone,
    { dateStyle: "medium", timeStyle: "medium" }, locale)).join(" – ");

  return (
    <CollapsibleCard id={id} open={open} onToggle={onToggle} className={`order-3 ${live ? "border-production/40 bg-production/5" : ""}`}
      title={<span className="grid gap-1"><span className="flex items-center gap-3">
        <h2>{t(title ?? (live ? "Current readings" : "Interval statistics"))}</h2>
        {live && <span className="rounded-full bg-production/15 px-2 py-1 text-xs text-surplus">{t("Live")}</span>}
      </span>{intervalLabel && <span className="text-xs font-normal text-muted-foreground">
        {t("Selected interval")}: {intervalLabel}
      </span>}</span>}>
      <div className="grid gap-2 pb-3">
        {live && <div className="text-sm text-muted-foreground">
          {latest && <p>{t("Measured {time}", {
            time: format(latest.stamp, zone, { dateStyle: "medium", timeStyle: "long" }, locale),
          })}</p>}
          {latestFetchedAt && <p>{t("Fetched {time}", {
            time: format(latestFetchedAt, zone, { dateStyle: "medium", timeStyle: "long" }, locale),
          })}</p>}
        </div>}
      </div>
        {(live ? latest : stats) ? <><dl className={`grid grid-cols-2 gap-4 sm:grid-cols-3 ${live ? "" : "lg:grid-cols-5"}`}>
          {metrics.map(([label, value, delta]) => (
            <div key={label} className="rounded-lg bg-muted p-3">
              <dt className="text-sm text-muted-foreground">{t(label)}</dt>
              <dd className={`mt-1 text-lg font-semibold tabular-nums ${
                delta && value > 0 ? "text-surplus" : delta && value < 0 ? "text-deficit" : ""
              }`}>
                {value == null ? "—" : `${(delta ? signedPower : power).format(value)} kW`}
              </dd>
            </div>
          ))}
        </dl>
        {!live && <p className="mt-3 text-sm text-muted-foreground">
          {t("Time-weighted averages · {count} paired readings.", { count: stats.paired_readings.toLocaleString(locale) })}
        </p>}
        {totals && <EnergySummary totals={totals} zone={zone} />}
        </> : <p role="status">{t(live ? "No readings available yet." : error ?? "Loading selection statistics…")}</p>}
    </CollapsibleCard>
  );
}

function SolarActivityCard({ activity, zone, open, onToggle }) {
  const { locale, t } = useLocale();
  const entries = [
    ["Sunrise", activity.sunrise, { timeStyle: "short" }],
    ["Sunset", activity.sunset, { timeStyle: "short" }],
    ["Production started (past 24 hours)", activity.production_started,
      { dateStyle: "medium", timeStyle: "short" }],
    ["Production ceased (past 24 hours)", activity.production_ceased,
      { dateStyle: "medium", timeStyle: "short" }],
  ];
  const hasSunTimes = activity.sunrise != null && activity.sunset != null;

  return (
    <CollapsibleCard id="solar" title={<h2>{t("Sunrise & sunset")}</h2>} open={open} onToggle={onToggle}>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {entries.map(([label, value, options]) => (
            <div key={label} className="rounded-lg bg-muted p-3">
              <dt className="text-sm text-muted-foreground">{t(label)}</dt>
              <dd className="mt-1 text-base font-semibold tabular-nums">
                {value == null ? "—" : format(value, zone, options, locale)}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">
          {t("Production is active above 0.05 kW; gaps over 30 minutes are ignored.")}
        </p>
        {!hasSunTimes && <p className="mt-1 text-xs text-muted-foreground">
          {t("Sunrise and sunset need station coordinates.")}
        </p>}
    </CollapsibleCard>
  );
}

function Dashboard({ templateId, permissions, station, page, source, live, onLiveChange, onExpired, dark }) {
  const { locale, t } = useLocale();
  const [range, setRange] = useState(readRange);
  const [edited, setEdited] = useState(null);
  const [series, setSeries] = useState(null);
  const [forecast, setForecast] = useState(null);
  const [current, setCurrent] = useState(null);
  const [currentError, setCurrentError] = useState("");
  const [currentRefreshing, setCurrentRefreshing] = useState(false);
  const [dongleSamples, setDongleSamples] = useState([]);
  const [historyMode, setHistoryMode] = useState(() => preference("historyMode") === "raw" ? "raw" : "totals");
  const [panels, setPanels] = useState(readPanels);
  const panelOpen = (id) => panels[id] ?? true;
  const onPanelToggle = (id, open) => setPanels((previous) => previous[id] === open ? previous : { ...previous, [id]: open });
  useEffect(() => savePanels(panels), [panels]);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [liveError, setLiveError] = useState("");
  const [selection, setSelection] = useState(null);
  const [selectionResult, setSelectionResult] = useState(null);
  const [message, setMessage] = useState("");
  const [job, setJob] = useState(null);
  const [revision, setRevision] = useState(0);
  const zone = station?.zone;
  const today = zone && dateKey(Date.now() / 1000, zone);
  const liveField = (stamp) => `${dateKey(stamp, zone)}T${new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).format(stamp * 1000)}`;
  const active = range.monthToDate && zone
    ? { start: `${today.slice(0, 7)}-01T00:00`, end: liveField(Math.max(now, Math.floor(Date.now() / 1000))) }
    : range.month ? monthBounds(range.month)
    : range.day ? dayBounds(range.day) : range.start ? range : today ? dayBounds(today) : {};
  const shownRange = live && zone
    ? { start: liveField(now - (source === "dongle" ? DONGLE_LIVE_WINDOW_SECONDS : LIVE_HALF_WINDOW_SECONDS)),
        end: liveField(now + (source === "dongle" ? 1 : LIVE_HALF_WINDOW_SECONDS)) }
    : active;
  const fields = edited ?? shownRange;
  const displayedDay = active.start?.slice(0, 10);
  const displayedMonth = displayedDay?.slice(0, 7);
  const pagination = series?.pagination;
  const dongleChart = page === "history" && live && source === "dongle";
  const chartSeries = dongleChart ? dongleLiveSeries(series, dongleSamples, zone, now, current) : series;
  const fetchedAt = dongleChart ? current?.flow?.fetched_at ?? series?.latest_fetched_at
    : live ? series?.latest_fetched_at ?? series?.fetched_at : series?.fetched_at;
  const activeSelection = series && selection && selection[0] >= series.start &&
    selection[1] <= series.end ? selection : null;
  const exportRange = dongleChart ? null : activeSelection;
  const exportPoints = historyMode === "raw" ? chartSeries?.raw_points : chartSeries?.points;
  const canExport = exportRange
    ? exportPoints?.some(([stamp]) => stamp >= exportRange[0] && stamp < exportRange[1])
    : exportPoints?.length;
  const historyTotals = activeSelection ? selectionResult?.interval === activeSelection
    ? selectionResult.totals : null : series?.totals;
  const forecastKwh = forecast?.days?.find(day => day.date === today)?.energy;

  useEffect(() => {
    if (!station || !permissions.can_read || page !== "flow" || templateId !== "orbit") return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const data = await api(`/api/stations/${station.id}/weather`, { signal: controller.signal });
        if (!controller.signal.aborted) setForecast(data);
      } catch {
        if (!controller.signal.aborted) setForecast(null);
      }
    };
    setForecast(null);
    load();
    const timer = setInterval(load, 15 * 60 * 1000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [station?.id, permissions.can_read, page, templateId]);

  useEffect(() => {
    setSelection(null);
    setEdited(null);
    setMessage("");
    setLiveError("");
  }, [live]);

  useEffect(() => {
    if (!station || !permissions.can_read || (page !== "flow" && !live)) return;
    const controller = new AbortController();
    const interval = source === "dongle" ? 1000 : 5000;
    let timer;
    let lastSuccess;
    setCurrent(null);
    setCurrentError("");
    setDongleSamples([]);
    const poll = async () => {
      const started = performance.now();
      setCurrentRefreshing(true);
      try {
        const reading = await api(`/api/stations/${station.id}/current?source=${source}`,
          { signal: controller.signal });
        if (!controller.signal.aborted) {
          lastSuccess = performance.now();
          setCurrent(reading);
          setCurrentError("");
          if (page === "history" && live && source === "dongle") {
            setDongleSamples((samples) => appendDongleSample(samples, reading));
            setNow(reading.latest.stamp);
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error.status === 401) onExpired();
        else {
          const transient = !error.status || error.status >= 500;
          if (source === "dongle" && transient && performance.now() - lastSuccess < 5000) return;
          lastSuccess = undefined;
          setCurrent(null);
          setCurrentError(error.message);
        }
      } finally {
        if (!controller.signal.aborted) {
          setCurrentRefreshing(false);
          timer = setTimeout(poll, Math.max(0, interval - (performance.now() - started)));
        }
      }
    };
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [station?.id, permissions.can_read, source, onExpired, page, live]);

  useEffect(() => {
    if (!station || !permissions.can_read) return;
    let controller;
    let timer;
    let stopped = false;
    const load = async (refreshLive = false) => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const path = `/api/stations/${station.id}`;
      const readCache = async () => {
        const currentTime = Math.floor(Date.now() / 1000);
        const query = page === "flow" ? new URLSearchParams(dayBounds(dateKey(currentTime, zone)))
          : live ? new URLSearchParams({
          start: currentTime - LIVE_HALF_WINDOW_SECONDS,
          end: source === "dongle" ? currentTime + 1 : currentTime + LIVE_HALF_WINDOW_SECONDS,
        })
          : range.monthToDate ? new URLSearchParams({
            start: `${dateKey(currentTime, zone).slice(0, 7)}-01T00:00`, end: currentTime + 1,
          }) : range.month || range.day || range.start ? new URLSearchParams(active) : "";
        const data = await api(`${path}/power?${query}`, { signal });
        if (!signal.aborted) {
          setSeries(data);
          if (page === "history" && live) setNow(Math.floor(Date.now() / 1000));
        }
      };
      setRefreshing(true);
      try {
        await readCache();
        if (!refreshLive || signal.aborted) return;
        const { id } = await api(`${path}/live`, { body: {}, signal });
        if (id) {
          while (!signal.aborted) {
            const result = await api(`/api/jobs/${id}`, { signal });
            if (result.state === "failed") throw new Error(result.detail ?? "Live refresh failed.");
            if (result.state === "completed") break;
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          if (signal.aborted) return;
        }
        await readCache();
        setLiveError("");
      } catch (error) {
        if (signal.aborted) return;
        if (error.status === 401) onExpired();
        else if (refreshLive) setLiveError(error.message);
        else setMessage(error.message);
      } finally {
        if (!signal.aborted) setRefreshing(false);
      }
    };
    setSeries(null);
    const refresh = async () => {
      const fastRefresh = page === "flow" || (live && source === "cloud");
      const refreshUpstream = source === "cloud" && (live || (page === "flow" && permissions.can_live));
      await load(refreshUpstream);
      if (!stopped) timer = setTimeout(refresh, fastRefresh ? 5000 : 60000);
    };
    refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [station?.id, permissions.can_read, permissions.can_live, range, revision, onExpired, live, page, source]);

  useEffect(() => {
    if (page !== "history" || !activeSelection) return;
    const controller = new AbortController();
    const [start, end] = activeSelection;
    const query = new URLSearchParams({ start, end });
    api(`/api/stations/${station.id}/power?${query}`, { signal: controller.signal })
      .then(({ stats, totals }) => {
        if (!controller.signal.aborted) setSelectionResult({ interval: activeSelection, stats, totals });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error.status === 401) onExpired();
        else setSelectionResult({ interval: activeSelection, error: error.message });
      });
    return () => controller.abort();
  }, [activeSelection, series, station?.id, onExpired, page]);

  useEffect(() => {
    if (!job?.id || !["queued", "running"].includes(job.state)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const status = await api(`/api/jobs/${job.id}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setJob({ ...status, id: job.id });
        if (status.state === "completed") setRevision((value) => value + 1);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error.status === 401) onExpired();
        else setMessage(error.message);
        setJob(null);
      }
    }, 1500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [job, onExpired]);

  function selectRange(next) {
    onLiveChange(false);
    setLiveError("");
    setSelection(null);
    setRange(next);
    saveRange(next);
    setEdited(null);
    setMessage("");
  }

  function apply(event) {
    event.preventDefault();
    if (!fields.start || !fields.end || fields.start >= fields.end) {
      setMessage("Enter a start and an end, with the end later than the start.");
      return;
    }
    selectRange(fields);
  }

  async function refetch(repair) {
    setMessage("");
    const body = repair ? fields : {};
    if (repair && (!body.start || !body.end || body.start >= body.end)) {
      setMessage("Enter a valid interval to repair.");
      return;
    }
    try {
      const { id } = await api(`/api/stations/${station.id}/refetch`, { body });
      setJob({ id, state: "queued" });
    } catch (error) {
      if (error.status === 401) onExpired();
      else setMessage(error.message);
    }
  }

  if (!station) return <Alert><AlertDescription>{t("No stations available yet.")}</AlertDescription></Alert>;
  if (!permissions.can_read) return <Alert><AlertDescription>{t("Read access is disabled for this account.")}</AlertDescription></Alert>;

  return (
    <>
    <div className="grid gap-3 sm:gap-5">
      {page === "history" && <CollapsibleCard id="filters" title={t("Filters")} open={panelOpen("filters")}
        onToggle={onPanelToggle} className="order-1">
        <form onSubmit={apply} className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end">
            {[["start", "From"], ["end", "To"]].map(([key, label]) => (
              <div key={key} className="col-span-2 grid min-w-0 gap-1 sm:col-auto">
                <Label htmlFor={key} className="text-xs">{t(label)}</Label>
                <Input id={key} className="h-8 text-sm" type="datetime-local" step={live ? 1 : 60} value={fields[key] ?? ""} readOnly={live}
                  onChange={(event) => setEdited({ ...fields, [key]: event.target.value })} />
              </div>
            ))}
            <div className="col-span-2 flex flex-wrap gap-2 sm:contents">
            {permissions.can_read && <Button size="sm" type="submit" disabled={live}>{t("Apply")}</Button>}
            {permissions.can_read && <Button size="sm" type="button" variant="outline" onClick={() => selectRange({})}>{t("Today")}</Button>}
            {permissions.can_read && <Button size="sm" type="button"
              variant={!live && range.monthToDate ? "secondary" : "outline"}
              aria-pressed={Boolean(!live && range.monthToDate)}
              onClick={() => selectRange({ monthToDate: true })}>{t("Month to date")}</Button>}
            </div>
        </form>
      </CollapsibleCard>}

      {message && <Alert variant="destructive"><AlertDescription>{t(message)}</AlertDescription></Alert>}
      {(page === "flow" || live) && liveError && <Alert><AlertDescription>{t(liveError)}</AlertDescription></Alert>}
      {(page === "flow" || live) && currentError && <Alert variant="destructive"><AlertDescription>{t(currentError)}</AlertDescription></Alert>}

      {page === "flow" && <section className="order-1 grid gap-3 sm:order-2 sm:gap-5">
        <EnergyFlow templateId={templateId} capacity={station.capacity_kw} flow={current?.flow} zone={series?.zone ?? zone} source={source}
          forecastKwh={forecastKwh} producedKwh={series?.totals?.production}
          open={panelOpen("flow")} onToggle={onPanelToggle}
          loading={!current && !currentError} refreshing={currentRefreshing} />
        {series?.stats && <IntervalStats title="Today's statistics · Cloud" stats={series.stats}
          totals={series.totals} zone={series.zone} id="flow-stats" open={panelOpen("flow-stats")}
          onToggle={onPanelToggle} />}
      </section>}

      {page === "history" && <CollapsibleCard id="chart" open={panelOpen("chart")} onToggle={onPanelToggle}
        className="order-2" title={<h2>{live ? t(dongleChart ? "Cloud history + Dongle live" : "Cloud history") : range.monthToDate ? t("Month to date")
            : range.start ? t("Custom interval") : displayedDay && format(
            Date.parse(`${displayedDay}T12:00:00Z`) / 1000, "UTC",
            range.month ? { month: "long", year: "numeric" } : { dateStyle: "long" }, locale,
          )}</h2>}>
        <div className="grid gap-3 pb-3 sm:flex sm:flex-wrap sm:items-center sm:justify-between">
          <div className="grid gap-2 sm:flex sm:flex-wrap sm:items-center">
            <div className="inline-flex w-fit rounded-lg border border-border bg-muted p-1" role="group" aria-label={t("Chart data")}>
              {[["totals", "Totals"], ["raw", "Raw data"]].map(([mode, label]) => (
                <Button key={mode} type="button" size="sm" aria-pressed={historyMode === mode}
                  variant={historyMode === mode ? "default" : "ghost"}
                  className={historyMode === mode ? "shadow-sm" : "text-muted-foreground hover:text-foreground"}
                  onClick={() => { savePreference("historyMode", mode); setHistoryMode(mode); }}>{t(label)}</Button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
            {["csv", "parquet"].map(format => (
              <Button key={format} type="button" size="sm" variant="outline" disabled={!canExport}
                onClick={async () => {
                  try {
                    const encode = format === "csv" ? historyCsv : historyParquet;
                    const data = await encode(chartSeries, historyMode, exportRange);
                    const [start, end] = exportRange ?? [chartSeries.start, chartSeries.end];
                    downloadHistory(data, `deye-${station.id}-${historyMode}-${start}-${end}.${format}`);
                  } catch {
                    setMessage(t("Export failed. Please try again."));
                  }
                }}>
                {t(format === "csv" ? "Export CSV" : "Export Parquet")}
              </Button>
            ))}
            </div>
          </div>
          {!live && pagination && Object.values(pagination).some(Boolean) &&
          <nav aria-label={t("Chart period")} className="flex flex-wrap gap-2">
            {pagination.previous_month && <Button type="button" variant="outline"
              onClick={() => selectRange({ month: shiftMonth(displayedMonth, -1) })}>
              <ChevronsLeft /> {t("Previous month")}
            </Button>}
            {pagination.previous_day && <Button type="button" variant="outline"
              onClick={() => selectRange({ day: shiftDay(displayedDay, -1) })}>
              <ArrowLeft /> {t("Previous day")}
            </Button>}
            {pagination.next_day && <Button type="button" variant="outline"
              onClick={() => selectRange({ day: shiftDay(displayedDay, 1) })}>
              {t("Next day")} <ArrowRight />
            </Button>}
            {pagination.next_month && <Button type="button" variant="outline"
              onClick={() => selectRange({ month: shiftMonth(displayedMonth, 1) })}>
              {t("Next month")} <ChevronsRight />
            </Button>}
          </nav>}
          <div role="status" aria-live="polite" data-slot="refresh-status"
            className="flex h-4 w-full items-center justify-end text-xs text-muted-foreground">
            {refreshing && <><RefreshCw aria-hidden="true" className="mr-1.5 size-3 animate-spin" />
              {t("Refreshing chart…")}</>}
          </div>
        </div>
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            {powerSeries[historyMode].map(({label, color}) => <span key={label} className="flex items-center gap-2">
              <i aria-hidden="true" className="h-1 w-4 rounded-full" style={{ backgroundColor: `var(${color})` }} />
              {t(label)}
            </span>)}
          </div>
          {chartSeries ? <>
            <p className="mt-2 text-sm text-muted-foreground">
              {t(dongleChart ? "Cloud history is the baseline; live dongle samples continue it in this browser session."
                : "Drag across the chart to select an interval. Click to reset.")}
            </p>
            <PowerChart key={`${station.id}-${source}-${live}`} series={chartSeries}
              selection={dongleChart ? null : activeSelection}
              onSelect={dongleChart ? () => {} : setSelection} dark={dark}
              now={live ? now : undefined} mode={historyMode} />
            <p className="text-sm text-muted-foreground">{chartSeries.zone} · {t("Last fetch: {time}", {
              time: fetchedAt ? format(fetchedAt, chartSeries.zone, { dateStyle: "medium", timeStyle: live ? "long" : "short" }, locale)
                : t("Pending first sync"),
            })}</p>
          </> : <p role="status" className="grid h-72 place-items-center text-sm text-muted-foreground sm:h-86 lg:h-100">
            {t(message ? "Chart data unavailable" : "Loading chart…")}
          </p>}
      </CollapsibleCard>
      }

      {page === "history" && (series?.stats || dongleChart) && <IntervalStats
        title={live && !activeSelection ? `Current readings · ${source === "dongle" ? "Dongle" : "Cloud"}` : undefined}
        stats={activeSelection ? selectionResult?.interval === activeSelection
          ? selectionResult.stats : null : series?.stats}
        error={selectionResult?.interval === activeSelection ? selectionResult?.error : null}
        totals={historyTotals}
        selection={activeSelection ?? (!live && series ? [series.start, series.end] : null)}
        zone={series?.zone ?? zone} live={live && !activeSelection}
        latest={current?.latest} latestFetchedAt={current?.flow?.fetched_at}
        id="history-stats" open={panelOpen("history-stats")} onToggle={onPanelToggle} />}

      {page === "history" && (series?.stats || dongleChart) && <EnergySankey
        id="history-sankey" totals={historyTotals} className="order-4"
        open={panelOpen("history-sankey")} onToggle={onPanelToggle} />}

      {page === "history" && permissions.can_refetch && <CollapsibleCard id="refetch" title={t("Data refresh")}
        open={panelOpen("refetch")} onToggle={onPanelToggle} className="order-5">
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => refetch(false)}>{t("Refetch latest")}</Button>
          <Button type="button" variant="outline" onClick={() => refetch(true)}>{t("Repair selected interval")}</Button>
          {job && <span role="status" className="text-sm text-muted-foreground">
            {t("Refetch: {status}", { status: t(job.state) })}{job.detail && ` · ${t(job.detail)}`}
          </span>}
        </div>
      </CollapsibleCard>}
    </div>
    <footer className="mt-8 border-t border-border pt-5">
      {series?.solar_activity && <SolarActivityCard activity={series.solar_activity} zone={series.zone}
        open={panelOpen("solar")} onToggle={onPanelToggle} />}
    </footer>
    </>
  );
}

function pageFromPath() {
  return ({ "/history": "history", "/weather": "weather" })[window.location.pathname] ?? "flow";
}

function App() {
  const [rate, setRate] = useState(() => preference("rate"));
  const price = rate.trim() ? Number(rate.replace(",", ".")) : NaN;

  const [locale, setLocale] = useState(() => preference("locale") === "ro-RO"
    ? "ro-RO" : defaultLocale);
  const t = (key) => translate(locale, key);
  const [session, setSession] = useState(undefined);
  const [stationId, setStationId] = useState(() => preference("station"));
  const [page, setPage] = useState(pageFromPath);
  const [showLogin, setShowLogin] = useState(false);
  const [error, setError] = useState("");
  const [templateId, setTemplateId] = useState(() => {
    const saved = preference("template");
    return templates.find(item => item.id === saved)?.id ?? templates[0].id;
  });
  const [theme, setTheme] = useState(() => {
    const saved = preference("theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const [source, setSource] = useState(readSource);
  const [live, setLive] = useState(false);
  const [dark, setDark] = useState(false);
  const settingsDialog = useRef(null);
  const station = session?.stations?.find(({ id }) => String(id) === stationId) ?? session?.stations?.[0];
  const selectedSource = sourceForStation(source, station?.id, session?.dongle_stations);
  const onExpired = useCallback(() => { setSession(null); setLive(false); }, []);
  const openSession = async () => {
    setSession(await api("/api/stations"));
    setShowLogin(false);
  };
  const continueAsGuest = async () => {
    await api("/api/guest", { body: {} });
    await openSession();
  };

  useLayoutEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    function applyTheme() {
      const enabled = theme === "dark" || (theme === "system" && system.matches);
      document.documentElement.classList.toggle("dark", enabled);
      setDark(enabled);
    }
    applyTheme();
    system.addEventListener("change", applyTheme);
    return () => system.removeEventListener("change", applyTheme);
  }, [theme]);

  useEffect(() => {
    api("/api/stations").then(setSession).catch((failure) => {
      if (failure.status !== 401) setError(failure.message);
      setSession(null);
    });
  }, []);

  useEffect(() => {
    const changed = () => setPage(pageFromPath());
    window.addEventListener("popstate", changed);
    return () => window.removeEventListener("popstate", changed);
  }, []);

  function navigate(event, next) {
    event.preventDefault();
    if (page === next) return;
    window.history.pushState(null, "", `/${next}`);
    setPage(next);
  }

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
    document.title = `${translate(locale, page === "flow" ? "Flow" : page === "weather" ? "Weather" : "History")} · ${translate(locale, "Solar dashboard")}`;
  }, [locale, page]);

  async function logout() {
    try {
      await api("/api/logout", { body: {} });
      setSession(null);
      setLive(false);
      setError("");
    } catch (failure) {
      setError(failure.message);
    }
  }

  function chooseTheme(next) {
    savePreference("theme", next);
    setTheme(next);
  }

  return (
    <LocaleContext.Provider value={locale}>
      <main className="mx-auto max-w-6xl px-3 py-4 sm:px-7 sm:py-12">
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2 sm:mb-6 sm:gap-3">
          <h1 className="flex items-center gap-3 text-xl font-semibold tracking-tight sm:text-4xl">
            <Sun aria-hidden="true" className="size-7 shrink-0 text-primary sm:size-9" />
            {t("Solar dashboard")}
          </h1>
          <nav className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:gap-3">
            {session?.stations?.length > 1 && <div className="flex items-center gap-2">
              <Label htmlFor="station">{t("Station")}</Label>
              <NativeSelect id="station" value={station.id}
                onChange={(event) => { savePreference("station", event.target.value); setStationId(event.target.value); setLive(false); }}>
                {session.stations.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </NativeSelect>
            </div>}
            {session && <div className="flex items-center rounded-lg bg-muted p-1" aria-label={t("Pages")}>
              {[["flow", "Flow"], ["history", "History"], ["weather", "Weather"]].map(([target, label]) => (
                <a key={target} href={`/${target}`} aria-current={page === target ? "page" : undefined}
                  onClick={(event) => navigate(event, target)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${page === target
                    ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"}`}>
                  {t(label)}
                </a>
              ))}
            </div>}
            {page === "history" && session && (session.can_live || session.guest) && <Button type="button" size="sm"
              variant={live ? "default" : "outline"} title={t(selectedSource === "dongle"
                ? "Dongle live samples stay in this browser session."
                : "Live updates shared data for everyone.")}
              aria-pressed={live} onClick={() => setLive((value) => !value)}>{t("Live")}</Button>}
            <Button variant="outline" size="icon" type="button" aria-pressed={dark}
              aria-label={t(dark ? "Switch to light theme" : "Switch to dark theme")}
              title={t(dark ? "Switch to light theme" : "Switch to dark theme")}
              onClick={() => chooseTheme(dark ? "light" : "dark")}>
              {dark ? <Sun /> : <Moon />}
            </Button>
            <Button variant="outline" type="button" onClick={() => settingsDialog.current?.showModal()}>
              <Settings2 /> {t("Settings")}
            </Button>
            {session && !session.guest && <Button variant="outline" type="button" onClick={logout}><LogOut /> {t("Sign out")}</Button>}
            {session?.guest && !showLogin && <Button variant="outline" type="button" onClick={() => setShowLogin(true)}>{t("Sign in")}</Button>}
          </nav>
        </header>
        <dialog ref={settingsDialog} aria-labelledby="settings-title"
          className="fixed inset-0 m-auto max-h-[calc(100vh-2rem)] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-border bg-card p-0 text-card-foreground shadow-xl backdrop:bg-black/50"
          onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
          <div className="flex items-center justify-between border-b border-border px-5 py-4">
            <h2 id="settings-title" className="text-lg font-semibold">{t("Settings")}</h2>
            <Button type="button" variant="ghost" size="icon" aria-label={t("Close")}
              onClick={() => settingsDialog.current?.close()}><X /></Button>
          </div>
          <div className="grid gap-5 p-5">
            {session && <div className="grid gap-2">
              <Label htmlFor="current-source">{t("Current source")}</Label>
              <NativeSelect id="current-source" className="w-full" value={selectedSource} onChange={(event) => {
                const next = event.target.value;
                saveSource(next);
                setSource(next);
              }}>
                <option value="cloud">{t("Cloud")}</option>
                <option value="dongle">{t("Dongle")}</option>
              </NativeSelect>
            </div>}
            <div className="grid gap-2">
              <Label htmlFor="tariff">{t("Import tariff")} (RON/kWh)</Label>
              <Input id="tariff" maxLength={16} inputMode="decimal" placeholder="—" value={rate}
                aria-invalid={!!rate && !(Number.isFinite(price) && price >= 0)}
                onChange={event => {
                  const value = event.target.value;
                  setRate(value);
                  savePreference("rate", value);
                }} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="language">{t("Language")}</Label>
              <NativeSelect id="language" className="w-full" value={locale} onChange={(event) => {
                const next = event.target.value;
                savePreference("locale", next);
                setLocale(next);
              }}>
                <option value="en-US" lang="en-US">English (US)</option>
                <option value="ro-RO" lang="ro-RO">Română</option>
              </NativeSelect>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="flow-template">{t("Flow template")}</Label>
              <NativeSelect id="flow-template" className="w-full" value={templateId} onChange={event => {
                const next = event.target.value;
                setTemplateId(next);
                savePreference("template", next);
              }}>
                {templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </NativeSelect>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="theme">{t("Theme")}</Label>
              <NativeSelect id="theme" className="w-full" value={theme} onChange={(event) => {
                chooseTheme(event.target.value);
              }}>
                <option value="light">{t("Light")}</option>
                <option value="dark">{t("Dark")}</option>
                <option value="system">{t("System")}</option>
              </NativeSelect>
            </div>
          </div>
        </dialog>
        {error && <Alert variant="destructive"><AlertDescription>{t(error)}</AlertDescription></Alert>}
        {session === undefined ? <p role="status">{t("Loading…")}</p>
          : session && (!session.guest || !showLogin)
            ? page === "weather" && station && session.can_read
              ? <Weather key={station.id} station={station} api={api} onExpired={onExpired} />
              : <TariffContext.Provider value={price}><Dashboard templateId={templateId} key={station?.id} permissions={session} station={station} page={page} source={selectedSource}
                live={live} onLiveChange={setLive} onExpired={onExpired} dark={dark} /></TariffContext.Provider>
            : <Login onLogin={openSession} onGuest={session?.guest
              ? () => setShowLogin(false) : continueAsGuest} guestSession={Boolean(session?.guest)} />}
      </main>
    </LocaleContext.Provider>
  );
}

migratePreferences();
createRoot(document.getElementById("root")).render(<App />);
