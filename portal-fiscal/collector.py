import datetime as dt
import hashlib
import html
import json
import re
import urllib.parse
import urllib.request
from pathlib import Path

BASE = Path("portal-fiscal")
FEED = BASE / "feed.json"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"

DESCARTE = (
    "licitacao", "licitação", "pregao", "pregão", "inexigibilidade",
    "concurso", "nomeacao", "nomeação", "exoneracao", "exoneração",
    "aposentadoria", "pensao", "pensão", "diarias", "diárias",
    "extrato de contrato", "termo aditivo",
)


def get_text(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,*/*;q=0.8"})
    with urllib.request.urlopen(req, timeout=25) as resp:
        raw = resp.read()
    return raw.decode("utf-8", errors="replace")


def limpar_html(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def parse_data(raw):
    if not raw:
        return None
    m = re.search(r"(\d{4}-\d{2}-\d{2})", raw)
    if m:
        return m.group(1)
    m = re.search(r"(\d{2})/(\d{2})/(\d{4})", raw)
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else None


def chave_unica(fonte, titulo, data_evento):
    for tipo, pat in [
        ("ATC", r"\bAto T[eé]cnico Conjunto\s*n?[º°]?\s*(\d+)[/\s.-]+(\d{4})"),
        ("AC", r"\bAto Conjunto[^0-9]{0,15}(\d+)[/\s.-]+(\d{4})"),
        ("RES", r"\bResolu[cç][aã]o[^0-9]{0,15}(\d+)[/\s.-]+(\d{4})"),
        ("NT", r"\b(?:NT|Nota T[eé]cnica)\s*([\d.]+)"),
    ]:
        m = re.search(pat, titulo, re.I)
        if m:
            nums = "-".join(g.replace(".", "") for g in m.groups())
            return f"{tipo}-{nums}"
    base = f"{fonte.lower()}|{re.sub(r'\\W+', ' ', titulo.lower()).strip()}|{data_evento or ''}"
    return "HASH-" + hashlib.sha1(base.encode()).hexdigest()[:12]


def selo_cgibs(titulo):
    low = titulo.lower()
    if any(p in low for p in ("entrevista", "diz presidente", "afirma presidente")):
        return "BASTIDOR"
    return "NORMA"


def ler_cgibs():
    home = get_text("https://cgibs.gov.br/")
    vistos, itens = set(), []
    for href, corpo in re.findall(r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', home, re.I | re.S):
        titulo = limpar_html(corpo)
        if len(titulo) < 28 or titulo.lower().startswith("cgibs -"):
            continue
        link = urllib.parse.urljoin("https://cgibs.gov.br/", href)
        if link.rstrip("/") == "https://cgibs.gov.br" or link in vistos:
            continue
        vistos.add(link)
        data_ev = None
        try:
            pag = limpar_html(get_text(link))
            m = re.search(r"Publica[cç][aã]o:\s*(\d{2}/\d{2}/\d{4})", pag, re.I)
            data_ev = parse_data(m.group(1)) if m else None
        except Exception:
            pass
        itens.append((titulo[:180], link, data_ev))
        if len(itens) >= 12:
            break
    return itens


def main():
    BASE.mkdir(parents=True, exist_ok=True)
    hoje = dt.datetime.now(dt.timezone(dt.timedelta(hours=-3))).isoformat(timespec="seconds")
    mapa, status = {}, {}

    try:
        brutos = ler_cgibs()
        status["CGIBS"] = {"estado": "ok", "verificado_em": hoje}
        for titulo, link, data_ev in brutos:
            if any(p in titulo.lower() for p in DESCARTE):
                continue
            chave = chave_unica("CGIBS", titulo, data_ev)
            mapa[chave] = {
                "chave_unica": chave,
                "titulo": titulo,
                "categoria": "Reforma CBS/IBS",
                "selo": selo_cgibs(titulo),
                "data_evento": data_ev,
                "data_incerta": data_ev is None,
                "data_coleta": hoje[:10],
                "superada": False,
                "fonte": "CGIBS",
                "fontes_secundarias": [],
                "url": link,
            }
    except Exception as e:
        status["CGIBS"] = {"estado": "indisponivel", "verificado_em": hoje, "motivo": f"{type(e).__name__}: {e}"[:80]}

    itens = sorted(mapa.values(), key=lambda x: x.get("data_evento") or "", reverse=True)
    FEED.write_text(
        json.dumps({"atualizado_em": hoje, "status_fontes": status, "itens": itens}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"OK: {len(itens)} itens salvos em {FEED}")


if __name__ == "__main__":
    main()
