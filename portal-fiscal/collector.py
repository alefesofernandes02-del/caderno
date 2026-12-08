import datetime as dt
import email.utils
import hashlib
import json
import os
import re
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

BASE = Path("portal-fiscal")
FEED = BASE / "feed.json"

HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36",
    "Accept": "application/json, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
    "Accept-Language": "pt-BR,pt;q=0.9",
}

RSS_FEEDS = {
    "STF": ("STF/STJ/TST", "https://stf.jus.br"),
    "STJ": ("STF/STJ/TST", "https://stj.jus.br"),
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


def get_bytes(url):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=25) as resp:
        return resp.read()


def parse_data(raw):
    if not raw:
        return None
    m = re.search(r"(\d{4}-\d{2}-\d{2})", raw)
    if m:
        return m.group(1)
    try:
        return email.utils.parsedate_to_datetime(raw).date().isoformat()
    except Exception:
        return None


def chave_unica(fonte, titulo, data_evento):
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
        ("PL", r"\bPL\s*n?[º°]?\s*(\d+)[/\s.-]+(\d{4})"),
    ]:
        m = re.search(pat, titulo, re.I)
        if m:
            nums = "-".join(g.replace(".", "") for g in m.groups())
            return f"{tipo}-{nums}"
    base = f"{fonte.lower()}|{re.sub(r'\\W+', ' ', titulo.lower()).strip()}|{data_evento or ''}"
    return "HASH-" + hashlib.sha1(base.encode()).hexdigest()[:12]


def ler_rss(url):
    raw = get_bytes(url).lstrip(b"\xef\xbb\xbf \t\r\n")
    if raw[:20].lower().startswith((b"<!doctype", b"<html")):
        raise ValueError("retornou_html")
    root = ET.fromstring(raw)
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


def ler_camara_api(data_ini, data_fim):
    qs = urllib.parse.urlencode({
        "dataApresentacaoInicio": data_ini,
        "dataApresentacaoFim": data_fim,
        "siglaTipo": "PLP,PEC,PL",
        "itens": 50,
        "ordem": "DESC",
        "ordenarPor": "id",
    })
    data = json.loads(get_bytes(f"https://camara.leg.br?{qs}"))
    itens = []
    for p in data.get("dados", []):
        sigla = f"{p.get('siglaTipo', '')} {p.get('numero', '')}/{p.get('ano', '')}".strip()
        ementa = (p.get("ementa") or "").strip()
        titulo = f"{sigla} - {ementa}"[:180]
        url = f"https://camara.leg.br{p.get('id', '')}"
        itens.append((titulo, url, p.get("dataApresentacao") or ""))
    return itens


def ler_senado_api():
    raw = get_bytes("https://senado.leg.br")
    data = json.loads(raw)
    materias = (
        data.get("ListaMateriasAtualizadas", {})
        .get("Materias", {})
        .get("Materia", [])
    )
    if isinstance(materias, dict):
        materias = [materias]
    itens = []
    for m in materias:
        ident = m.get("IdentificacaoMateria", {})
        sigla = f"{ident.get('SiglaSubtipoMateria', '')} {ident.get('NumeroMateria', '')}/{ident.get('AnoMateria', '')}".strip()
        ementa = (m.get("EmentaMateria") or "").strip()
        titulo = f"{sigla} - {ementa}"[:180]
        cod = ident.get("CodigoMateria", "")
        url = f"https://senado.leg.br{cod}"
        pub = m.get("DataUltimaAtualizacao") or ""
        if sigla:
            itens.append((titulo, url, pub))
    return itens


def gravar(mapa, fonte, categoria, selo, brutos, hoje, filtrar=True):
    for titulo, link, pub in brutos:
        low = titulo.lower()
        if any(p in low for p in DESCARTE):
            continue
        if filtrar and not any(p in low for p in INCLUSAO):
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
            "selo": selo,
            "data_evento": data_ev,
            "data_incerta": data_ev is None,
            "data_coleta": hoje[:10],
            "superada": False,
            "fonte": fonte,
            "fontes_secundarias": [],
            "url": link,
        }


def main():
    BASE.mkdir(parents=True, exist_ok=True)
    agora = dt.datetime.now(dt.timezone(dt.timedelta(hours=-3)))
    hoje = agora.isoformat(timespec="seconds")
    ini_5d = (agora.date() - dt.timedelta(days=5)).isoformat()
    fim = agora.date().isoformat()

    atual = {"itens": [], "status_fontes": {}}
    if FEED.exists():
        try:
            atual = json.loads(FEED.read_text(encoding="utf-8"))
        except Exception:
            pass

    mapa = {i["chave_unica"]: i for i in atual.get("itens", []) if "chave_unica" in i}
    status = {}

    for fonte, (categoria, url) in RSS_FEEDS.items():
        try:
            gravar(mapa, fonte, categoria, "JULGAMENTO", ler_rss(url), hoje)
            status[fonte] = {"estado": "ok", "verificado_em": hoje}
        except Exception as e:
            status[fonte] = {"estado": "indisponivel", "verificado_em": hoje, "motivo": f"{type(e).__name__}: {e}"[:80]}

    for fonte, fn in [
        ("Camara API", lambda: ler_camara_api(ini_5d, fim)),
        ("Senado API", ler_senado_api),
    ]:
        try:
            gravar(mapa, fonte, "Reforma CBS/IBS", "PROJETO", fn(), hoje)
            status[fonte] = {"estado": "ok", "verificado_em": hoje}
        except Exception as e:
            status[fonte] = {"estado": "indisponivel", "verificado_em": hoje, "motivo": f"{type(e).__name__}: {e}"[:80]}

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
