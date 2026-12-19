"""Estimate where measured solar energy went, including later battery use."""
import math
import os


def battery_efficiency():
    value = float(os.getenv("BATTERY_ROUND_TRIP_EFFICIENCY", "0.9"))
    if not 0 < value <= 1:
        raise ValueError("BATTERY_ROUND_TRIP_EFFICIENCY must be between 0 and 1")
    return value


def boundaries(row):
    """Linear constraints where a source, load or allocation changes direction."""
    _, battery, home, grid, solar, ups = row
    load = home + ups
    net = solar - load
    return (battery, grid, solar, load, net, net + battery, net + grid,
            net + battery + grid, battery + grid)


def segment_cuts(before, after, start, end, available, efficiency):
    first, last = before[0], after[0]
    duration = last - first
    cuts = {first, last}
    for a, b in zip(boundaries(before), boundaries(after)):
        if a * b < 0:
            cuts.add(first + duration * a / (a - b))
    # When known energy runs out, later discharge has unknown provenance.
    # Solve the integral of the linear discharge curve in watt-seconds.
    if before[1] < 0 < after[1]:
        # Include the charging triangle that precedes the direction change.
        available += -before[1] * duration * (-before[1] / (after[1] - before[1])) * efficiency / 7200000
    if available > 0 and max(before[1], after[1]) > 0:
        slope = (after[1] - before[1]) / duration
        offset = -before[1] / slope if before[1] < 0 else 0
        initial = max(0, before[1])
        target = available * 3600000
        discriminant = initial ** 2 + 2 * slope * target
        if discriminant >= 0:
            until_empty = offset + 2 * target / (initial + math.sqrt(discriminant))
            if until_empty < duration:
                cuts.add(first + until_empty)
    cuts.update((start, end))
    return sorted(x for x in cuts if first <= x <= min(end, last))


def flow_energy(db, station, start, end):
    """Use observed inverter flows; attribute only charge seen in the archive.

    The solar and non-solar battery balances are mixed proportionally on
    discharge. An unknown starting balance earns no credit. A 20-minute gap
    contributes no energy, while the observed balances carry over it.
    """
    efficiency = battery_efficiency()
    rows = db.execute("""
        SELECT serial, stamp, battery, home, grid, solar, ups
        -- Include the next sample to interpolate through the interval end.
        FROM flow_power WHERE station=? AND stamp<=? + 1200
        ORDER BY serial, stamp
    """, [station, end]).fetchall()
    result = dict.fromkeys(("solar_to_battery", "grid_export", "battery_solar_use"))
    result["efficiency"] = efficiency
    coverage = {}
    # Keep charge observed before and inside the requested interval separate.
    # Only the portion of the prior balance actually discharged enters the
    # diagram as carried-in energy, so one solar kWh is never a second source.
    balances = {}
    previous = {}
    links = {}

    def add_link(source, target, amount):
        if amount > 1e-9:
            key = (source, target)
            links[key] = links.get(key, 0.0) + amount

    for serial, stamp, battery, home, grid, solar, ups in rows:
        current = (stamp, battery, home, grid, solar, ups)
        earlier = previous.get(serial)
        previous[serial] = current
        if earlier is None or earlier[0] >= end or not 0 < stamp - earlier[0] <= 1200:
            continue
        if any(value is None for value in (*earlier[1:], *current[1:])):
            continue
        first = earlier[0]
        balance = list(balances.get(serial, (0.0, 0.0, 0.0, 0.0)))
        cuts = segment_cuts(earlier, current, start, end, sum(balance), efficiency)
        for left, right in zip(cuts, cuts[1:]):
            if left >= right:
                continue
            fraction = ((left + right) / 2 - first) / (stamp - first)
            values = [before + (after - before) * fraction
                      for before, after in zip(earlier[1:], current[1:])]
            battery_kw, home_kw, grid_kw, solar_kw, ups_kw = (value / 1000 for value in values)
            hours = (right - left) / 3600
            load = max(0, home_kw + ups_kw)
            solar_kw = max(0, solar_kw)
            direct = min(solar_kw, load)
            surplus = solar_kw - direct
            charge = max(0, -battery_kw)
            discharge_kw = max(0, battery_kw)
            grid_import = max(0, grid_kw)
            grid_export = max(0, -grid_kw)
            solar_charge = min(surplus, charge)
            battery_home = min(discharge_kw, max(0, load - direct))
            grid_home = min(grid_import, max(0, load - direct - battery_home))
            grid_charge = min(max(0, grid_import - grid_home), charge - solar_charge)
            export = min(grid_export, max(0, surplus - solar_charge))
            battery_export = min(max(0, discharge_kw - battery_home), grid_export - export)
            selected = right > start

            if battery_kw < 0:
                offset = 2 if selected else 0
                balance[offset] += solar_charge * hours * efficiency
                balance[offset + 1] += (charge - solar_charge) * hours * efficiency
                prior_solar = prior_other = unknown_discharge = 0.0
                solar_home = solar_export = solar_other = 0.0
            else:
                discharge = discharge_kw * hours
                known = sum(balance)
                known_discharge = min(discharge, known)
                fraction_used = known_discharge / known if known else 0.0
                used = [amount * fraction_used for amount in balance]
                balance = [max(0.0, amount - spent) for amount, spent in zip(balance, used)]
                prior_solar, prior_other = used[:2]
                unknown_discharge = max(0.0, discharge - known_discharge)
                solar_discharged = used[0] + used[2]
                if discharge:
                    solar_home = solar_discharged * battery_home / discharge_kw
                    solar_export = solar_discharged * battery_export / discharge_kw
                    solar_other = solar_discharged - solar_home - solar_export
                else:
                    solar_home = solar_export = solar_other = 0.0

            if selected:
                coverage[serial] = coverage.get(serial, 0) + right - left
                for key, amount in (("solar_to_battery", solar_charge * hours),
                                    ("flow_production", solar_kw * hours),
                                    ("flow_consumption", load * hours),
                                    ("flow_direct", direct * hours),
                                    ("grid_import", grid_import * hours),
                                    ("total_export", grid_export * hours),
                                    ("charge", charge * hours),
                                    ("discharge", discharge_kw * hours),
                                    ("grid_export", export * hours),
                                    ("battery_solar_use", solar_home)):
                    result[key] = (result.get(key) or 0.0) + amount
                unaccounted_charge = max(0, charge - solar_charge - grid_charge)
                for source, target, amount in (
                    ("solar", "home", direct * hours),
                    ("solar", "battery", solar_charge * hours * efficiency),
                    ("solar", "export", export * hours),
                    ("solar", "other", (max(0, solar_kw - direct - solar_charge - export)
                                        + solar_charge * (1 - efficiency)) * hours),
                    ("grid", "home", grid_home * hours),
                    ("grid", "battery", grid_charge * hours * efficiency),
                    ("grid", "other", (max(0, grid_import - grid_home - grid_charge)
                                       + grid_charge * (1 - efficiency)) * hours),
                    ("prior_solar", "battery", prior_solar),
                    ("prior_other", "battery", prior_other + unknown_discharge),
                    ("battery", "home", battery_home * hours),
                    ("battery", "export", battery_export * hours),
                    ("battery", "other", max(0, discharge_kw - battery_home - battery_export) * hours),
                    ("unaccounted", "home", max(0, load - direct - battery_home - grid_home) * hours),
                    ("unaccounted", "battery", unaccounted_charge * hours * efficiency),
                    ("unaccounted", "other", unaccounted_charge * hours * (1 - efficiency)),
                    ("unaccounted", "export", max(0, grid_export - export - battery_export) * hours),
                ):
                    add_link(source, target, amount)
        balances[serial] = tuple(balance)

    for prior_solar, prior_other, current_solar, current_other in balances.values():
        add_link("battery", "stored", current_solar + current_other)

    result["flow_seconds"] = min((coverage.get(serial, 0) for serial in previous), default=0)
    if coverage:
        result["conversion_loss"] = result["charge"] * (1 - efficiency)
        result["residual"] = (result["flow_production"] + result["grid_import"]
                              + result["discharge"] - result["flow_consumption"]
                              - result["total_export"] - result["charge"])
    result["flow_links"] = [{"source": source, "target": target, "value": value}
                            for (source, target), value in links.items()]
    return result
