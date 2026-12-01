"""Publie le tableau de bord et l’ordre établi sur le dernier tour."""

import json
import math
from datetime import datetime, timezone
from pathlib import Path

import algorithm


LEADERBOARD_URL = "https://raw.githubusercontent.com/exofri/ensim-trade-center/main/docs/data/leaderboard.json"
TRADERS = ("clement", "random_trader", "random_buyer", "random_seller")
DATA_PATH = Path(__file__).resolve().parents[1] / "docs" / "data" / "observations.json"
MARKET_HISTORY_WINDOW = 500  # Nombre maximal de tours dans le relevé du prof.


def describe_order(prices, product, signal, stock):
    current = prices[-1]
    if product in algorithm.LIQUIDATE_PRODUCTS:
        if not math.isfinite(current) or current <= 0:
            reason = "Prix indisponible pour la vente continue."
        elif signal < 0:
            reason = "Vente automatique à chaque tour jusqu’à épuisement du stock."
        else:
            reason = "Stock de C épuisé. Les rachats de C sont désactivés."
        return {"price": current, "signal": signal, "buy_limit": None, "sell_limit": None,
                "mode": "liquidation", "reason": reason}

    buy, sell = algorithm.signal_limits(prices, product)
    direct = algorithm.uses_direct_sale(product, stock)
    raw = algorithm.compute_signal(prices, product) if signal == 0 else 0
    reason = "Historique insuffisant pour établir un seuil."
    if signal > 0:
        reason = "Rebond dans la zone d’achat."
    elif direct and signal < 0:
        reason = "Vente du surplus de stock. Le prix actuel dépasse le seuil de vente."
    elif signal < 0:
        reason = "Sommet au-dessus du seuil de vente, puis baisse confirmée."
    elif raw > 0 or (raw < 0 and not direct):
        reason = "Ordre ramené à zéro par le budget ou le stock."
    elif direct and sell is not None:
        if current <= sell:
            reason = "Stock supérieur à 200. Le prix actuel doit dépasser le seuil de vente."
        else:
            reason = "Surplus de stock inférieur à la taille minimale d’un ordre."
    elif buy is not None or sell is not None:
        before, previous, current = prices[-3:]
        if before > previous < current:
            reason = "Rebond au-dessus du seuil d’achat." if buy is not None else "Rebond sans seuil d’achat disponible."
        elif before < previous > current:
            reason = "Sommet sous le seuil de vente." if sell is not None else "Retournement sans seuil de vente disponible."
        else:
            reason = "Aucun retournement sur les trois derniers prix."
    order = {"price": current, "signal": signal, "buy_limit": buy, "sell_limit": sell, "reason": reason}
    if direct:
        order["mode"] = "direct_sale"
    return order


def performance_point(row, leaderboard):
    values = {entry["id"]: entry["total_value"] for entry in leaderboard["leaderboard"]}
    return {
        "turn": row["t"],
        "at": row["timestamp"],
        "values": {name: values[name] for name in TRADERS if name in values},
    }


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def historical_limits(rows, products):
    """Recalcule chaque seuil avec les prix que le bot pouvait voir à ce tour."""
    limits = {}
    for product in products:
        series = [row[product] for row in rows]
        buy, sell = [], []
        for end in range(1, len(series) + 1):
            low, high = algorithm.signal_limits(series[max(0, end - MARKET_HISTORY_WINDOW):end], product)
            buy.append(low)
            sell.append(high)
        limits[product] = {"buy": buy, "sell": sell}
    return limits


def update_round(market, holdings, leaderboard, data_path=DATA_PATH, decision_path=algorithm.DECISION_PATH):
    history = market["history"]
    if not history:
        raise ValueError("Historique du marché vide.")
    market_time, ranking_time = (
        datetime.fromisoformat(feed["generated_at"]).astimezone(timezone.utc)
        for feed in (market, leaderboard)
    )
    if abs((market_time - ranking_time).total_seconds()) > 5:
        raise ValueError("Le marché et le classement ne correspondent pas au même relevé.")

    data = json.loads(data_path.read_text(encoding="utf-8")) if data_path.exists() else {"performance": [], "decisions": []}
    row = history[-1]
    turn = row["t"]
    last_decision = data["decisions"][-1] if data["decisions"] else None
    if last_decision and turn < last_decision["turn"]:
        return False
    if data["performance"] and turn < data["performance"][-1]["turn"]:
        raise ValueError("Le tour reçu est antérieur au dernier classement déjà enregistré.")

    product_names = market["products"]
    # Conserve les anciens cours quand le flux public commence à glisser.
    prices_by_turn = {entry["turn"]: entry for entry in data.get("market", {}).get("prices", [])}
    prices_by_turn.update({entry["t"]: {"turn": entry["t"], **{name: entry[name] for name in product_names}} for entry in history})
    price_history = [prices_by_turn[t] for t in sorted(prices_by_turn) if t <= turn]
    snapshot = {
        "turn": turn,
        "cash": holdings["money"],
        "stocks": {name: holdings["products"][name] for name in product_names},
        "prices": price_history,
        "thresholds": historical_limits(price_history, product_names),
    }
    ranking = {
        "turn": turn,
        "at": row["timestamp"],
        "rows": [
            {
                "id": entry["id"],
                "name": entry.get("name", entry["id"]),
                "total_value": entry["total_value"],
                "baseline": bool(entry.get("baseline", False)),
            }
            for entry in leaderboard["leaderboard"]
        ],
    }
    decision = algorithm.build_decision(market, holdings)
    products = {
        name: describe_order([entry[name] for entry in history], name, decision[name], holdings["products"][name])
        for name in product_names
    }
    same_turn = last_decision is not None and turn == last_decision["turn"]
    if same_turn and last_decision["products"] == products:
        if data.get("market") == snapshot and data.get("leaderboard") == ranking:
            return False
        data["market"] = snapshot
        data["leaderboard"] = ranking
        write_json(data_path, data)
        return True

    data["market"] = snapshot
    data["leaderboard"] = ranking
    point = performance_point(row, leaderboard)
    if data["performance"] and data["performance"][-1]["turn"] == turn:
        data["performance"][-1] = point
    else:
        data["performance"].append(point)
    entry = {"turn": turn, "at": decision["updated_at"], "products": products}
    # Un réglage peut changer l’ordre à envoyer avant le prochain tour.
    if same_turn:
        data["decisions"][-1] = entry
    else:
        data["decisions"].append(entry)
    write_json(decision_path, decision)
    write_json(data_path, data)
    return True


def main():
    changed = update_round(
        algorithm.fetch_json(algorithm.MARKET_URL),
        algorithm.fetch_json(algorithm.HOLDINGS_URL),
        algorithm.fetch_json(LEADERBOARD_URL),
    )
    print("Données du marché et du portefeuille actualisées." if changed else "Aucun nouveau tour à traiter.")


if __name__ == "__main__":
    main()
