# Caderno Digital — PWA para TCL Tab 10L Gen 4

Caderno digital e anotador de PDF em HTML5, CSS e JavaScript puro. Funciona offline e sincroniza com o Google Drive.

## Arquivos

| Arquivo | Função |
|---|---|
| `index.html` | Estrutura, ícones e diálogos |
| `styles.css` | Design com vidro fosco, cantos de 24px e temas claro, creme e grafite |
| `app.js` | Tinta, rejeição de palma, Arrumar Letra, PDF, IndexedDB e Google Drive |
| `sw.js` | Service Worker que guarda o app e as bibliotecas para uso offline |
| `manifest.webmanifest`, `icons/` | Instalação como app |

## 1. Rodar no computador

```powershell
python -m http.server 5173
```
Abra `http://localhost:5173`.

## 2. Colocar no tablet (precisa de HTTPS)

Service Worker e login do Google só funcionam em **HTTPS**. O jeito mais simples é o **GitHub Pages**:

1. Crie um repositório (ex.: `caderno`) e envie todos os arquivos.
2. Em **Settings → Pages**, escolha *Deploy from branch → main → / (root)*.
3. No tablet, abra `https://SEU_USUARIO.github.io/caderno/` no Chrome.
4. Toque em **⋮ → Instalar app** (ou *Adicionar à tela inicial*).
5. Abra o app uma vez com internet. Depois disso ele funciona offline.

## 3. Configurar o `CLIENT_ID` do Google Drive

1. Acesse <https://console.cloud.google.com/> e crie um projeto (ex.: *Caderno Digital*).
2. Em **APIs e serviços → Biblioteca**, ative a **Google Drive API**.
3. Em **APIs e serviços → Tela de consentimento OAuth** (*Google Auth Platform*):
   - Tipo **Externo**. Preencha o nome do app e o seu e-mail.
   - Em **Escopos**, adicione `.../auth/drive.file`. Esse escopo dá acesso só aos arquivos criados pelo app.
   - Em **Usuários de teste**, adicione o seu Gmail. Enquanto o app estiver em modo de teste, só esses usuários conseguem entrar.
4. Em **Credenciais → Criar credenciais → ID do cliente OAuth**:
   - Tipo: **Aplicativo da Web**.
   - **Origens JavaScript autorizadas**: `https://SEU_USUARIO.github.io` e, para testes, `http://localhost:5173`.
   - Não é preciso URI de redirecionamento.
5. Copie o ID gerado (`xxxx.apps.googleusercontent.com`) e cole na linha 9 do `app.js`:
   ```js
   const CLIENT_ID = 'xxxx.apps.googleusercontent.com';
   ```
6. Envie o `app.js` atualizado. No app, toque em **Entrar com Google**.
   A pasta **`Meu_Caderno_Digital`** é criada no seu Drive.

> No modo de teste do Google, o acesso expira a cada 7 dias e é preciso entrar de novo. Para não expirar, publique o app na tela de consentimento. Com o escopo `drive.file`, a publicação não precisa de verificação.

## Como a sincronização funciona

- Tudo é salvo primeiro no **IndexedDB** do tablet, então nada se perde sem internet.
- Com o login ativo, cada caderno vira `Título.caderno.json` na pasta `Meu_Caderno_Digital`. Os PDFs importados também são enviados.
- A sincronização roda sozinha 4 segundos depois de cada mudança, quando a internet volta e quando você volta para a estante.
- O token do Google dura cerca de 1 hora. Quando ele vence, o indicador mostra **"Toque para sincronizar"**.
- Para levar seus cadernos a outro aparelho: **Ajustes → Restaurar do Drive**.

## Dicas de uso no TCL Tab 10L

- **Película de hidrogel:** a pressão é ignorada. Um toque leve já risca, e a espessura muda só com a velocidade.
- **Palma:** se a mão ainda riscar, diminua o *raio máximo do toque* em Ajustes (ex.: 10–12). Se a caneta falhar, aumente.
- **Escudo de Palma** (ícone de escudo): faixa embaixo para apoiar a mão. Arraste a alça para mudar a altura.
- **Caixa de Escrita Ampliada:** escreva grande na caixa e o texto entra pequeno na página. Arraste a moldura azul na página. A caixa avança sozinha perto da borda; use **↵** para ir à próxima linha.
- **Arrumar Letra:** endireita a linha inclinada, alinha à pauta, iguala o tamanho e o espaço entre palavras e suaviza tremores. Para desfazer, use ↶.
- **Tema:** o botão da lua alterna entre papel branco, creme e grafite.
