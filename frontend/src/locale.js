import { createContext, useCallback, useContext } from "react";

export const defaultLocale = "en-US";
export const LocaleContext = createContext(defaultLocale);

const romanian = {
  "Solar power history": "Istoricul energiei solare",
  "Language": "Limbă",
  "Theme": "Temă",
  "Light": "Luminoasă",
  "Dark": "Întunecată",
  "System": "Sistem",
  "Sign in": "Autentificare",
  "Signing in…": "Se autentifică…",
  "Sign out": "Deconectare",
  "Continue as guest": "Continuă ca vizitator",
  "Back to dashboard": "Înapoi la panou",
  "Live updates shared data for everyone.": "Actualizarea în direct schimbă datele comune pentru toți utilizatorii.",
  "Refreshing chart…": "Se actualizează graficul…",
  "Sunrise & sunset": "Răsărit și apus",
  "Sunrise": "Răsărit",
  "Sunset": "Apus",
  "Production started (past 24 hours)": "Producția a început (ultimele 24 de ore)",
  "Production ceased (past 24 hours)": "Producția s-a oprit (ultimele 24 de ore)",
  "Production is active above 0.05 kW; gaps over 30 minutes are ignored.": "Producția este considerată activă peste 0,05 kW; pauzele de peste 30 de minute sunt ignorate.",
  "Sunrise and sunset need station coordinates.": "Răsăritul și apusul necesită coordonatele stației.",
  "Username": "Nume de utilizator",
  "Password": "Parolă",
  "Check your username and password.": "Verifică numele de utilizator și parola.",
  "Loading…": "Se încarcă…",
  "Station": "Stație",
  "From": "De la",
  "To": "Până la",
  "Apply": "Aplică",
  "Today": "Astăzi",
  "Month to date": "Luna în curs",
  "Live": "În direct",
  "Live power": "Putere în direct",
  "Custom interval": "Interval personalizat",
  "Chart period": "Perioada graficului",
  "Previous month": "Luna anterioară",
  "Next month": "Luna următoare",
  "Previous day": "Ziua anterioară",
  "Next day": "Ziua următoare",
  "Production": "Producție",
  "Consumption": "Consum",
  "Delta": "Diferență",
  "Now": "Acum",
  "Power chart label": "Puterea produsă și consumată, în kilowați",
  "No readings for this interval": "Nu există măsurători pentru acest interval",
  "Drag across the chart to select an interval. Click to reset.": "Trage pe grafic pentru a selecta un interval. Fă clic pentru a reseta selecția.",
  "Last fetch: {time}": "Ultima preluare: {time}",
  "Pending first sync": "Se așteaptă prima sincronizare",
  "Chart data unavailable": "Datele graficului nu sunt disponibile",
  "Loading chart…": "Se încarcă graficul…",
  "Current readings": "Măsurători curente",
  "Interval statistics": "Statistici pentru interval",
  "Measured {time}": "Măsurat la {time}",
  "Fetched {time}": "Preluat la {time}",
  "Average production": "Producție medie",
  "Peak production": "Producție maximă",
  "Average consumption": "Consum mediu",
  "Peak consumption": "Consum maxim",
  "Average delta": "Diferență medie",
  "Average delta uses {count} paired readings.": "Diferența medie se calculează din {count} perechi de măsurători.",
  "Estimated energy totals": "Totaluri estimate de energie",
  "Energy bill savings": "Economie la factura de energie",
  "Solar surplus": "Surplus solar",
  "energyTotalsNote": "Economia estimează energia solară folosită în momentul producerii. Surplusul este producția solară care depășește consumul simultan. Golurile mai mari de 15 minute sunt excluse.",
  "No readings available yet.": "Încă nu există măsurători.",
  "Loading selection statistics…": "Se încarcă statisticile pentru selecție…",
  "Refetch latest": "Preia din nou datele recente",
  "Repair selected interval": "Repară intervalul selectat",
  "Refetch: {status}": "Preluare: {status}",
  "queued": "în așteptare",
  "running": "în curs",
  "completed": "finalizată",
  "failed": "eșuată",
  "Enter a start and an end, with the end later than the start.": "Introdu începutul și sfârșitul intervalului. Sfârșitul trebuie să fie ulterior începutului.",
  "Enter a valid interval to repair.": "Introdu un interval valid pentru reparare.",
  "No stations available yet.": "Încă nu există stații disponibile.",
  "Live refresh failed.": "Actualizarea în direct a eșuat.",
  "Live refresh failed. Showing saved readings.": "Actualizarea în direct a eșuat. Sunt afișate măsurătorile salvate.",
  "Two refetches per user per rolling minute": "Sunt permise două preluări pe utilizator într-un interval de un minut.",
  "Provide a start and end with end later than start": "Introdu începutul și sfârșitul intervalului. Sfârșitul trebuie să fie ulterior începutului.",
  "See service logs": "Consultă jurnalele serviciului",
  "Service restarted": "Serviciul a fost repornit",
  "Failed to fetch": "Conexiunea cu serviciul a eșuat.",
  "Request failed ({status})": "Cererea a eșuat ({status}).",
};

const english = {
  "Power chart label": "Production and consumption power in kilowatts",
  "energyTotalsNote": "Savings estimate solar energy used as it was generated. Surplus is solar production above simultaneous consumption. Gaps longer than 15 minutes are excluded.",
};

export function translate(locale, key, values = {}) {
  const requestError = /^Request failed \((\d+)\)$/.exec(key);
  if (requestError) return translate(locale, "Request failed ({status})", { status: requestError[1] });
  const dictionary = locale === "ro-RO" ? romanian : english;
  const message = Object.hasOwn(dictionary, key) ? dictionary[key] : key;
  return message.replace(/\{(\w+)\}/g, (placeholder, name) => values[name] ?? placeholder);
}

export function useLocale() {
  const locale = useContext(LocaleContext);
  const t = useCallback((key, values) => translate(locale, key, values), [locale]);
  return { locale, t };
}
