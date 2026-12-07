import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft, ArrowRight, LogOut, Sun } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { dateKey, dayBounds, format, readRange, saveRange, shiftDay } from "./dates";
import { PowerChart } from "./power-chart";
import "./index.css";

async function api(path, { body, signal } = {}) {
  const response = await fetch(path, {
    signal,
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

function Login({ onLogin }) {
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
      <CardHeader><CardTitle><h2>Sign in</h2></CardTitle></CardHeader>
      <CardContent>
        <form className="grid gap-4" onSubmit={submit}>
          <div className="grid gap-2">
            <Label htmlFor="user">Username</Label>
            <Input id="user" name="user" autoComplete="username" required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" autoComplete="current-password" required />
          </div>
          {message && <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>}
          <Button disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
        </form>
      </CardContent>
    </Card>
  );
}

function IntervalStats({ stats, selection, zone, error }) {
  const power = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
  const signedPower = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 3, signDisplay: "exceptZero",
  });
  const metrics = [
    ["Average production", stats?.average_production],
    ["Peak production", stats?.peak_production],
    ["Average consumption", stats?.average_consumption],
    ["Peak consumption", stats?.peak_consumption],
    ["Average delta", stats?.average_delta, true],
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle><h2>Interval statistics</h2></CardTitle>
        {selection && <p className="text-sm text-muted-foreground">
          {selection.map((stamp) => format(stamp, zone, { dateStyle: "medium", timeStyle: "medium" })).join(" – ")}
        </p>}
      </CardHeader>
      <CardContent>
        {stats ? <><dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {metrics.map(([label, value, delta]) => (
            <div key={label} className="rounded-lg bg-muted p-3">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className={`mt-1 text-lg font-semibold tabular-nums ${
                delta && value > 0 ? "text-surplus" : delta && value < 0 ? "text-deficit" : ""
              }`}>
                {value == null ? "—" : `${(delta ? signedPower : power).format(value)} kW`}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-sm text-muted-foreground">
          Average delta uses {stats.paired_readings.toLocaleString()} paired readings.
        </p></> : <p role="status">{error ?? "Loading selection statistics…"}</p>}
      </CardContent>
    </Card>
  );
}

function Dashboard({ permissions, onExpired, dark }) {
  const [stationId, setStationId] = useState("");
  const [range, setRange] = useState(readRange);
  const [edited, setEdited] = useState(null);
  const [series, setSeries] = useState(null);
  const [selection, setSelection] = useState(null);
  const [selectionResult, setSelectionResult] = useState(null);
  const [message, setMessage] = useState("");
  const [job, setJob] = useState(null);
  const [revision, setRevision] = useState(0);
  const station = permissions.stations.find(({ id }) => String(id) === stationId) ?? permissions.stations[0];
  const zone = station?.zone;
  const today = zone && dateKey(Date.now() / 1000, zone);
  const active = range.day ? dayBounds(range.day) : range.start ? range : today ? dayBounds(today) : {};
  const fields = edited ?? active;
  const displayedDay = range.day ?? (range.start ? range.start.slice(0, 10) : today);
  const activeSelection = series && selection && selection[0] >= series.start &&
    selection[1] <= series.end ? selection : null;

  useEffect(() => {
    if (!station || !permissions.can_read) return;
    let controller;
    const load = async () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const query = range.day || range.start ? new URLSearchParams(active) : "";
      try {
        const data = await api(`/api/stations/${station.id}/power?${query}`, { signal });
        if (!signal.aborted) setSeries(data);
      } catch (error) {
        if (signal.aborted) return;
        if (error.status === 401) onExpired();
        else setMessage(error.message);
      }
    };
    setSeries(null);
    load();
    const timer = setInterval(load, 60000);
    return () => {
      clearInterval(timer);
      controller?.abort();
    };
  }, [station?.id, permissions.can_read, range, revision, onExpired]);

  useEffect(() => {
    if (!activeSelection) return;
    const controller = new AbortController();
    const [start, end] = activeSelection;
    const query = new URLSearchParams({ start, end });
    api(`/api/stations/${station.id}/power?${query}`, { signal: controller.signal })
      .then(({ stats }) => {
        if (!controller.signal.aborted) setSelectionResult({ interval: activeSelection, stats });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error.status === 401) onExpired();
        else setSelectionResult({ interval: activeSelection, error: error.message });
      });
    return () => controller.abort();
  }, [activeSelection, series, station?.id, onExpired]);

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

  if (!station) return <Alert><AlertDescription>No stations available yet.</AlertDescription></Alert>;

  return (
    <div className="grid gap-5">
      <Card>
        <CardContent>
          <form onSubmit={apply} className="flex flex-wrap items-end gap-3">
            <div className="grid gap-2">
              <Label htmlFor="station">Station</Label>
              <NativeSelect id="station" value={station.id} onChange={(event) => {
                setEdited(null);
                setSelection(null);
                setStationId(event.target.value);
              }}>
                {permissions.stations.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </NativeSelect>
            </div>
            {[["start", "From"], ["end", "To"]].map(([key, label]) => (
              <div key={key} className="grid gap-2">
                <Label htmlFor={key}>{label}</Label>
                <Input id={key} type="datetime-local" value={fields[key] ?? ""}
                  onChange={(event) => setEdited({ ...fields, [key]: event.target.value })} />
              </div>
            ))}
            {permissions.can_read && <Button type="submit">Apply</Button>}
            {permissions.can_read && <Button type="button" variant="outline" onClick={() => selectRange({})}>Today</Button>}
          </form>
        </CardContent>
      </Card>

      {message && <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>}

      {permissions.can_read && <Card>
        <CardHeader className="gap-3 sm:flex sm:flex-wrap sm:items-center sm:justify-between">
          <CardTitle><h2>{range.start ? "Custom interval" : displayedDay && format(
            Date.parse(`${displayedDay}T12:00:00Z`) / 1000, "UTC", { dateStyle: "long" },
          )}</h2></CardTitle>
          <nav aria-label="Chart day" className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => selectRange({ day: shiftDay(displayedDay, -1) })}>
              <ArrowLeft /> Previous day
            </Button>
            <Button type="button" variant="outline" disabled={displayedDay >= today}
              onClick={() => selectRange({ day: shiftDay(displayedDay, 1) })}>
              Next day <ArrowRight />
            </Button>
          </nav>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-4 text-sm">
            <span className="flex items-center gap-2"><i className="h-1 w-4 rounded-full bg-production" />Production</span>
            <span className="flex items-center gap-2"><i className="h-1 w-4 rounded-full bg-consumption" />Consumption</span>
          </div>
          {series ? <>
            <p className="mt-2 text-sm text-muted-foreground">
              Drag across the chart to select an interval. Click to reset.
            </p>
            <PowerChart key={station.id} series={series} selection={activeSelection}
              onSelect={setSelection} dark={dark} />
            <p className="text-sm text-muted-foreground">{series.zone} · Last fetch: {series.fetched_at
              ? format(series.fetched_at, series.zone, { dateStyle: "medium", timeStyle: "short" })
              : "Pending first sync"}</p>
          </> : <p role="status" className="grid h-86 place-items-center text-sm text-muted-foreground">
            {message ? "Chart data unavailable" : "Loading chart…"}
          </p>}
        </CardContent>
      </Card>}

      {permissions.can_read && series?.stats && <IntervalStats
        stats={activeSelection ? selectionResult?.interval === activeSelection
          ? selectionResult.stats : null : series.stats}
        error={selectionResult?.interval === activeSelection ? selectionResult?.error : null}
        selection={activeSelection} zone={series.zone} />}

      {permissions.can_refetch && <Card>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => refetch(false)}>Refetch latest</Button>
          <Button type="button" variant="outline" onClick={() => refetch(true)}>Repair selected interval</Button>
          {job && <span role="status" className="text-sm text-muted-foreground">
            Refetch: {job.state}{job.detail && ` · ${job.detail}`}
          </span>}
        </CardContent>
      </Card>}
    </div>
  );
}

function App() {
  const [session, setSession] = useState(undefined);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem("deye-theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const [dark, setDark] = useState(false);
  const onExpired = useCallback(() => setSession(null), []);
  const openSession = async () => setSession(await api("/api/stations"));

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

  async function logout() {
    try {
      await api("/api/logout", { body: {} });
      setSession(null);
      setError("");
    } catch (failure) {
      setError(failure.message);
    }
  }

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-7 sm:py-12">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight sm:text-4xl">
          <Sun aria-hidden="true" className="size-7 shrink-0 text-primary sm:size-9" />
          Solar power history
        </h1>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Label htmlFor="theme">Theme</Label>
            <NativeSelect id="theme" value={theme} onChange={(event) => {
              const next = event.target.value;
              localStorage.setItem("deye-theme", next);
              setTheme(next);
            }}>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="system">System</option>
            </NativeSelect>
          </div>
          {session && <Button variant="outline" type="button" onClick={logout}><LogOut /> Sign out</Button>}
        </div>
      </header>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {session === undefined ? <p role="status">Loading…</p> : session
        ? <Dashboard permissions={session} onExpired={onExpired} dark={dark} />
        : <Login onLogin={openSession} />}
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
