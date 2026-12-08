import datetime as dt
import hashlib
import html
import json
import re
import ssl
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

INCLUSAO = (
    "icms", "cbs", "ibs", "pis", "cofins", "ipi", "irpj", "csll",
    "tribut", "fiscal", "receita", "sefaz", "nf-e", "nfe", "nfs-e",
    "sped", "etanol", "combust", "agro", "funrural", "senar",
    "progoias", "progoiás", "reforma", "selic", "energia", "cgibs",
    "nota tecnica", "nota técnica", "ato tecnico", "ato técnico",
    "ato conjunto", "pacote de liberacao", "pacote de liberação",
)


def get_text(url, accept="text/html,*/*;q=0.8", insecure=False):
    ctx = ssl._create_unverified_context() if insecure else None
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    with urllib.request.urlopen(req, timeout=25, context=ctx) as resp:
        raw = resp.read()
    for enc in ("utf-8", "latin-1"):
        try:
            return raw.decode(enc)
        except Exception:
            pass
    return raw.decode("utf-8", errors="replace")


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
        ("NT", r"\b(?:NT|Nota T[eé]cnica)\s*([\d.]+)"),
        ("IN", r"\b(?:IN|Instru[cç][aã]o Normativa)[^0-9]{0,12}([\d.]+)[/\s.-]+(\d{4})"),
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


def limpar_html(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def ler_links(url, base_url, insecure=False):
    pagina = get_text(url, insecure=insecure)
    itens = []
    for href, corpo in re.findall(r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', pagina, re.I | re.S):
        titulo = limpar_html(corpo)
        if len(titulo) < 18:
            continue
        link = urllib.parse.urljoin(base_url, href)
        itens.append((titulo[:180], link, parse_data(titulo) or parse_data(href)))
    return itens


def ler_camara(data_ini, data_fim):
    qs = urllib.parse.urlencode({
        "dataApresentacaoInicio": data_ini,
        "dataApresentacaoFim": data_fim,
        "siglaTipo": "PLP,PEC,PL",
        "itens": 50,
    })
    txt = get_text(f"https://camara.leg.br?{qs}", accept="application/json").strip()
    if not txt.startswith("{"):
        raise ValueError("bloqueio_waf_nuvem")
    itens = []
    for p in json.loads(txt).get("dados", []):
        sigla = f"{p.get('siglaTipo', '')} {p.get('numero', '')}/{p.get('ano', '')}".strip()
        ementa = (p.get("ementa") or "").strip()
        link = f"https://camara.leg.br{p.get('id', '')}"
        itens.append((f"{sigla} - {ementa}"[:180], link, p.get("dataApresentacao")))
    return itens


def gravar(mapa, fonte, categoria, selo, brutos, hoje):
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
    ini_10d = (agora.date() - dt.timedelta(days=10)).isoformat()
    fim = agora.date().isoformat()

    atual = {"itens": [], "status_fontes": {}}
    if FEED.exists():
        try:
            atual = json.loads(FEED.read_text(encoding="utf-8"))
        except Exception:
            pass

    mapa = {i["chave_unica"]: i for i in atual.get("itens", []) if "chave_unica" in i}
    status = {}

    fontes = [
        ("Portal NF-e", "NT Tecnica NF-e/NFC-e", "NORMA",
         lambda: ler_links("https://fazenda.gov.br", "https://fazenda.gov.br", insecure=True)),
        ("CGIBS", "Reforma CBS/IBS", "NORMA",
         lambda: ler_links("https://cgibs.gov.br", "https://cgibs.gov.br")),
        ("SEFAZ-GO", "Goias / SEFAZ-GO", "NORMA",
         lambda: ler_links("https://receita.go.gov.br", "https://receita.go.gov.br")),
        ("Camara API", "Reforma CBS/IBS", "PROJETO",
         lambda: ler_camara(ini_10d, fim)),
    ]

    for fonte, cat, selo, fn in fontes:
        try:
            gravar(mapa, fonte, cat, selo, fn(), hoje)
            status[fonte] = {"estado": "ok", "verificado_em": hoje}
        except Exception as e:
            status[fonte] = {"estado": "indisponivel", "verificado_em": hoje, "motivo": f"{type(e).__name__}: {e}"[:80]}

    status["INLabs"] = {
        "estado": "indisponivel",
        "verificado_em": hoje,
        "motivo": "bloqueado_ip_nuvem_github",
    }

    itens = sorted(mapa.values(), key=lambda x: x.get("data_evento") or "", reverse=True)
    FEED.write_text(
        json.dumps({"atualizado_em": hoje, "status_fontes": status, "itens": itens}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"OK: {len(itens)} itens salvos em {FEED}")


if __name__ == "__main__":
    main()
