import datetime as dt
import email.utils
import hashlib
import json
import os
import re
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

BASE = Path("portal-fiscal")
FEED = BASE / "feed.json"

FEEDS = {
    "STF": ("STF/STJ/TST", "https://stf.jus.br"),
    "STJ": ("STF/STJ/TST", "https://stj.jus.br"),
    "Agencia Senado": ("Reforma CBS/IBS", "https://senado.leg.br"),
    "Agencia Camara": ("Reforma CBS/IBS", "https://camara.leg.br"),
}

DESCARTE = (
    "licitacao", "licitação", "pregao", "pregão", "inexigibilidade",
    "concurso", "nomeacao", "nomeação", "exoneracao", "exoneração",
    "aposentadoria", "pensao", "pensão", "diarias", "diárias",
    "extrato de contrato", "termo aditivo",
)

INCLUSAO = (
    "icms", "cbs", "ibs", "pis", "cofins", "ipi", "irpj", "csll",
    "tribut", "fiscal", "receita", "sefaz", "nf-e", "nfe", "nfs-e",
    "sped", "etanol", "combust", "agro", "funrural", "senar",
    "progoias", "progoiás", "reforma", "selic", "energia",
)


def parse_data(raw):
    if not raw:
        return None
    try:
        return email.utils.parsedate_to_datetime(raw).date().isoformat()
    except Exception:
        pass
    m = re.search(r"(\d{4}-\d{2}-\d{2})", raw)
    return m.group(1) if m else None


def chave_unica(fonte, titulo, data_evento):
    txt = f"{titulo}"
    for tipo, pat in [
        ("ADI", r"\bADI\s*n?[º°]?\s*([\d.]+)"),
        ("ADC", r"\bADC\s*n?[º°]?\s*([\d.]+)"),
        ("RE", r"\bRE\s*n?[º°]?\s*([\d.]+)"),
        ("RESP", r"\bREsp\s*n?[º°]?\s*([\d.]+)"),
        ("TEMA", r"\bTema\s*n?[º°]?\s*([\d.]+)"),
        ("NT", r"\bNT\s*([\d.]+)"),
        ("LC", r"\b(?:LC|Lei Complementar)\s*n?[º°]?\s*(\d+)[/\s.-]+(\d{4})"),
        ("DEC", r"\bDecreto\s*n?[º°]?\s*([\d.]+)[/\s.-]+(\d{4})"),
        ("PEC", r"\bPEC\s*n?[º°]?\s*(\d+)[/\s.-]+(\d{4})"),
        ("PLP", r"\bPLP\s*n?[º°]?\s*(\d+)[/\s.-]+(\d{4})"),
    ]:
        m = re.search(pat, txt, re.I)
        if m:
            nums = "-".join(g.replace(".", "") for g in m.groups())
            return f"{tipo}-{nums}"
    base = f"{fonte.lower()}|{re.sub(r'\\W+', ' ', titulo.lower()).strip()}|{data_evento or ''}"
    return "HASH-" + hashlib.sha1(base.encode()).hexdigest()[:12]


def selo_por_fonte(fonte, titulo):
    t = titulo.lower()
    if fonte in ("STF", "STJ"):
        return "JULGAMENTO"
    if fonte in ("Agencia Senado", "Agencia Camara") or re.search(r"\b(pl|plp|pec)\b", t):
        return "PROJETO"
    return "BASTIDOR"


def ler_rss(url):
    req = urllib.request.Request(url, headers={"User-Agent": "portal-fiscal/1.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        root = ET.fromstring(resp.read())
    itens = []
    for el in root.findall(".//item") + root.findall(".//{http://w3.org}entry"):
        titulo = (el.findtext("title") or el.findtext("{http://w3.org}title") or "").strip()
        link = (el.findtext("link") or "").strip()
        if not link:
            lk = el.find("{http://w3.org}link")
            link = lk.attrib.get("href", "") if lk is not None else ""
        pub = (
            el.findtext("pubDate")
            or el.findtext("{http://w3.org}published")
            or el.findtext("{http://w3.org}updated")
            or ""
        ).strip()
        if titulo:
            itens.append((titulo, link, pub))
    return itens


def main():
    BASE.mkdir(parents=True, exist_ok=True)
    hoje = dt.datetime.now(dt.timezone(dt.timedelta(hours=-3))).isoformat(timespec="seconds")

    atual = {"itens": [], "status_fontes": {}}
    if FEED.exists():
        try:
            atual = json.loads(FEED.read_text(encoding="utf-8"))
        except Exception:
            pass

    mapa = {i["chave_unica"]: i for i in atual.get("itens", []) if "chave_unica" in i}
    status = {}

    for fonte, (categoria, url) in FEEDS.items():
        try:
            brutos = ler_rss(url)
            status[fonte] = {"estado": "ok", "verificado_em": hoje}
        except Exception as e:
            status[fonte] = {"estado": "indisponivel", "verificado_em": hoje, "motivo": type(e).__name__}
            continue

        for titulo, link, pub in brutos:
            low = titulo.lower()
            if any(p in low for p in DESCARTE):
                continue
            if not any(p in low for p in INCLUSAO):
                continue

            data_ev = parse_data(pub)
            chave = chave_unica(fonte, titulo, data_ev)
            if chave in mapa:
                sec = mapa[chave].setdefault("fontes_secundarias", [])
                if fonte != mapa[chave]["fonte"] and fonte not in sec:
                    sec.append(fonte)
                continue

            mapa[chave] = {
                "chave_unica": chave,
                "titulo": titulo,
                "categoria": categoria,
                "selo": selo_por_fonte(fonte, titulo),
                "data_evento": data_ev,
                "data_incerta": data_ev is None,
                "data_coleta": hoje[:10],
                "superada": False,
                "fonte": fonte,
                "fontes_secundarias": [],
                "url": link,
            }

    tem_inlabs = bool(os.getenv("INLABS_EMAIL") and os.getenv("INLABS_SENHA"))
    status["INLabs"] = {
        "estado": "indisponivel",
        "verificado_em": hoje,
        "motivo": "download_xml_pendente" if tem_inlabs else "credenciais_ausentes",
    }

    itens = sorted(mapa.values(), key=lambda x: x.get("data_evento") or "", reverse=True)
    FEED.write_text(
        json.dumps({"atualizado_em": hoje, "status_fontes": status, "itens": itens}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"OK: {len(itens)} itens salvos em {FEED}")


if __name__ == "__main__":
    main()
