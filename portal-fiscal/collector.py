import datetime as dt
import hashlib
import http.cookiejar
import io
import json
import os
import re
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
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
)


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=25) as resp:
        raw = resp.read().decode("utf-8", errors="replace").strip()
    if not raw:
        raise ValueError("resposta_vazia")
    return json.loads(raw)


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
        ("NT", r"\b(?:NT|Nota T[eé]cnica)\s*([\d.]+)"),
        ("IN", r"\b(?:IN|Instru[cç][aã]o Normativa)[^0-9]{0,12}([\d.]+)[/\s.-]+(\d{4})"),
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


def ler_camara_api(data_ini, data_fim):
    qs = urllib.parse.urlencode({
        "dataApresentacaoInicio": data_ini,
        "dataApresentacaoFim": data_fim,
        "siglaTipo": "PLP,PEC,PL",
        "itens": 100,
        "ordem": "DESC",
        "ordenarPor": "id",
    })
    data = get_json(f"https://camara.leg.br?{qs}")
    itens = []
    for p in data.get("dados", []):
        sigla = f"{p.get('siglaTipo', '')} {p.get('numero', '')}/{p.get('ano', '')}".strip()
        ementa = (p.get("ementa") or "").strip()
        url = f"https://camara.leg.br{p.get('id', '')}"
        itens.append((f"{sigla} - {ementa}"[:180], url, p.get("dataApresentacao") or ""))
    return itens


def ler_senado_api():
    data = get_json("https://senado.leg.br")
    materias = data.get("ListaMateriasAtualizadas", {}).get("Materias", {}).get("Materia", [])
    if isinstance(materias, dict):
        materias = [materias]
    itens = []
    for m in materias:
        ident = m.get("IdentificacaoMateria", {})
        sigla = f"{ident.get('SiglaSubtipoMateria', '')} {ident.get('NumeroMateria', '')}/{ident.get('AnoMateria', '')}".strip()
        ementa = (m.get("EmentaMateria") or "").strip()
        cod = ident.get("CodigoMateria", "")
        url = f"https://senado.leg.br{cod}"
        if sigla:
            itens.append((f"{sigla} - {ementa}"[:180], url, m.get("DataUltimaAtualizacao") or ""))
    return itens


def ler_inlabs_do1(email, senha, datas):
    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    form = urllib.parse.urlencode({"email": email, "password": senha}).encode()
    req = urllib.request.Request(
        "https://in.gov.br",
        data=form,
        headers={"User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded"},
    )
    opener.open(req, timeout=25).read()
    if not any("inlabs_session_cookie" in c.name for c in cj):
        raise RuntimeError("login_inlabs_recusado")

    itens, baixados = [], 0
    for d in datas:
        nome = f"{d}-DO1.zip"
        url = f"https://in.gov.br{d}&dl={nome}"
        try:
            raw = opener.open(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=45).read()
        except Exception:
            continue
        if not raw.startswith(b"PK"):
            continue
        baixados += 1
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            for member in zf.namelist():
                if not member.lower().endswith(".xml"):
                    continue
                try:
                    root = ET.fromstring(zf.read(member))
                except Exception:
                    continue
                art = root.find(".//article")
                if art is None:
                    continue
                pub = parse_data(art.attrib.get("pubDate", "")) or d
                ident = "".join(root.findall(".//Identifica")[0].itertext()).strip() if root.findall(".//Identifica") else ""
                ementa = "".join(root.findall(".//Ementa")[0].itertext()).strip() if root.findall(".//Ementa") else ""
                texto = "".join(root.findall(".//Texto")[0].itertext()).strip() if root.findall(".//Texto") else ""
                titulo = (f"{ident} - {ementa}" if ementa else ident or texto[:120]).strip()[:180]
                blob = f"{titulo} {texto[:1500]}".lower()
                if any(p in blob for p in DESCARTE):
                    continue
                if not any(p in blob for p in INCLUSAO):
                    continue
                itens.append((titulo, f"https://in.gov.br{d}", pub))
    if baixados == 0:
        raise FileNotFoundError("sem_zip_do1_no_periodo")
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

    for fonte, fn in [
        ("Camara API", lambda: ler_camara_api(ini_10d, fim)),
        ("Senado API", ler_senado_api),
    ]:
        try:
            gravar(mapa, fonte, "Reforma CBS/IBS", "PROJETO", fn(), hoje)
            status[fonte] = {"estado": "ok", "verificado_em": hoje}
        except Exception as e:
            status[fonte] = {"estado": "indisponivel", "verificado_em": hoje, "motivo": f"{type(e).__name__}: {e}"[:80]}

    email = os.getenv("INLABS_EMAIL", "").strip()
    senha = os.getenv("INLABS_SENHA", "").strip()
    if not (email and senha):
        status["INLabs"] = {"estado": "indisponivel", "verificado_em": hoje, "motivo": "credenciais_ausentes"}
    else:
        datas = [(agora.date() - dt.timedelta(days=k)).isoformat() for k in range(3)]
        try:
            gravar(mapa, "INLabs DO1", "Diario Oficial da Uniao", "NORMA", ler_inlabs_do1(email, senha, datas), hoje, filtrar=False)
            status["INLabs"] = {"estado": "ok", "verificado_em": hoje}
        except Exception as e:
            status["INLabs"] = {"estado": "indisponivel", "verificado_em": hoje, "motivo": f"{type(e).__name__}: {e}"[:80]}

    itens = sorted(mapa.values(), key=lambda x: x.get("data_evento") or "", reverse=True)
    FEED.write_text(
        json.dumps({"atualizado_em": hoje, "status_fontes": status, "itens": itens}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"OK: {len(itens)} itens salvos em {FEED}")


if __name__ == "__main__":
    main()
