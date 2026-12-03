# MOBILE-01/S0 — involucro Android sperimentale

**NON È UN RILASCIO** e non è destinato a dati di studenti. L'applicazione di prova `it.trama.registrodocente.prova` viene costruita esclusivamente sui runner GitHub. Il codice dell'app rimane nel frontend Vite; **nessun server Node/Express** viene incorporato nel telefono.

- `package.json`: versioni specifiche Capacitor 8.6.3, indipendenti dal package/lock del Registro.
- `capacitor.config.json`: WebView con `webDir=../../dist`, nessun URL di distribuzione.
- `.github/workflows/mobile-01-android-probe.yml`: costruzione debug senza chiavi segrete, verifiche, archivio SHA-256 del commit e del pacchetto.
- La firma debug è temporanea: **non consente di promettere aggiornamenti senza perdita dati** tra esecutori.
- **HPR Android 11/11 REWORK:** l'APK precedente si avvia su telefono, ma lo screenshot rivela la barra di stato sovrapposta all'intestazione e «Gestisci» accostato ai titoli lunghi. Il nuovo candidato usa gli inset CSS nativi di Capacitor 8 per l'intestazione e il menu e distingue il nome di classe dalla sua descrizione, senza modificare i dati. **La correzione deve ancora essere verificata su APK ricostruito, e non rappresenta un PASS umano.** Tracciamento: issue #216.
- **M1 riconciliata:** PDF `html2pdf.js@0.10.1` e avvisi licenza inclusi in `assets/public/vendor` senza dipendenza CDN; nessun caricamento Google Fonts. Il workflow controlla **il contenuto effettivo dell'APK byte per byte**. Questo prova l'inclusione della libreria, non il salvataggio del PDF in Android.
- Il browser Android e il WebView Capacitor hanno archivi IndexedDB con origini differenti; passaggio dati solo tramite esportazione/ripristino cifrato, ancora da verificare sul dispositivo.
- Tutte le API Express/Gemini restano non incluse e devono degradare in modo sicuro quando offline.

**Per Beta 1:** asset e PDF locali, autenticazione locale, backup file Android, navigazione/Indietro, stabilità su aggiornamento e firma di rilascio sono attività future obbligatorie; vedasi issue #207 e #204.

## M2a — Prova di esportazione del backup Android

Il candidato introduce un selettore di documenti Android locale e un plugin che scrive soltanto il backup già cifrato, poi lo rilegge e restituisce una ricevuta di lunghezza/SHA-256. La vista Privacy aggiorna lo stato del backup solo dopo la ricevuta verificata. Annullamento, errore, bridge assente e interruzione non attivano il download Blob nativo e non attestano successo. Logging Capacitor disattivato. Destinazioni inizialmente limitate a Download e memoria locale Android, dimensione massima 32 MiB. La compilazione non attesta il salvataggio su un telefono, il ripristino o la persistenza del Vault: occorrono prove reali con dati sintetici prima della Beta 1. Tracciamento #215.

## M2b — Recupero di un documento cifrato

Il selettore Android apre soltanto documenti locali autorizzati. Il lettore nativo verifica dimensione (32 MiB), codifica e struttura dell'involucro cifrato, e restituisce il testo e l'impronta; il frontend confronta la ricevuta, autentica con il motore AES-GCM esistente e richiede conferma prima del ripristino transazionale già previsto. Nessuna password passa al codice Java. Le copie cifrate storiche senza versione sono ammesse dal lettore, mentre l'importazione dei JSON non cifrati rimane disponibile soltanto nel percorso browser esistente. La prova Chromium con ponte simulato deve verificare salvataggio, password errata, annullamento e ripristino di una classe sintetica. **Non equivale a una prova Android reale.**

## M2c — Prospetto PDF di lavoro (Analisi)

Il PDF viene generato localmente dal prospetto esistente, mantenendo i nominativi oscurati quando Privacy è attiva. Prima della scelta della cartella viene richiesto il consenso esplicito al salvataggio di un documento **non cifrato**. Nome neutro, provider locali, token monouso, limite 32 MiB, scrittura e rilettura SHA-256/lunghezza. Il lettore/writer backup resta distinto e invariato. Le verifiche automatiche simulano il ponte Android, ma non dimostrano l'apertura del file sul dispositivo. La qualifica riguarda solo il prospetto Analisi; le altre funzioni di stampa/condivisione restano fuori da questo incremento. Nessun rilascio o firma stabile.

Correzione M2c: il primo collaudo del prospetto reale non raggiungeva il selettore Android. La composizione usa ora direttamente jsPDF già incluso nella libreria locale, leggendo le righe del prospetto privacy-aware, senza rasterizzare il DOM nascosto. La pagina tecnica iniziale viene eliminata; intestazioni, colonne, righe, nota di lavoro e numerazione sono composte esplicitamente. Le verifiche richiedono contenuto testuale PDF oltre a firma, lunghezza e digest. Il collaudo reale Android resta necessario.

Revisione P2 Unicode: font DejaVu Sans locale con dipendenza esatta 2.37.3 e integrità lockfile; licenza inclusa nella build, entrambi i font presenti byte-per-byte nell'APK. In caso di testo fuori WinAnsi il PDF incorpora il carattere Unicode, verificando i glifi prima di salvare. I caratteri non coperti o fuori BMP sono rifiutati in modo esplicito anziché alterati. Test di estrazione PDF effettiva con due nominativi sintetici (polacco e cirillico), mascherati e non mascherati. Non implica supporto universale a tutti gli alfabeti o script complessi. Nessun caricamento da CDN.

## M4 — Identità Beta e firma stabile (candidato non distribuito)

Il conflitto Android M2→M2c è confermato dal confronto dei certificati debug degli artefatti: chiavi diverse, stessa identità sperimentale. La Beta usa una nuova identità `it.trama.registrodocente`, distinta dalla Prova, e parte da versionCode 10001. La compilazione release non firmata è separata dalla compilazione debug; la CI verifica identità, versione, assenza di debug e firma, asset locali e regole di esclusione del backup automatico. Nessuna chiave del titolare passa in GitHub Actions.

**Firma una tantum, in ambiente locale sotto il controllo del titolare:** creare un archivio PKCS12 con alias `registro-docente` usando keytool o Android Studio; conservarlo in due copie protette, fuori dal repository. Usare SDK Android build-tools 36.0.0 e lo script `sign-beta-locally.sh` con APK non firmato, SHA-256 atteso dal manifesto qualificato, archivio chiave locale, destinazione APK firmato; per gli aggiornamenti passare anche il precedente APK firmato. Le password sono richieste localmente dal firmatario, mai inserite in chat o nella riga di comando. Non usare una chiave debug o condivisa. Conservare SHA-256 del certificato pubblico e APK firmato precedente per la continuità. Non pubblicare prima dei gate.

**Migrazione:** non disinstallare la Prova. Installare la Beta firmata a fianco della Prova; configurare l'archivio protetto nella Beta e ripristinare il backup cifrato dimostrativo già verificato. Verificare classe Prova M2 e PDF, poi un secondo APK con versionCode maggiore e la medesima firma. Solo in seguito valutare la qualifica Beta 1. Le impostazioni di backup Android non sostituiscono la prova reale; non attestano il comportamento di ogni OEM. Niente dati scolastici reali durante i test.


## BETA2-UPDATE-03 — Preparazione del candidato Beta 2

Proposta RC1: `0.1.0-beta.2-rc.1`, versionCode `10003`, appId invariato `it.trama.registrodocente`. Il riferimento documentato Beta 1 RC2 è `10002` (sorgente originale `37c61d4c64993c986a3edcd2b421310adf20de92`); prima dell'aggiornamento effettivo occorre confermare l'identità e il codice della versione installata. La numerazione B4.3 laboratorio è indipendente e non costituisce un precedente professionale.

La procedura locale ammette Beta 1 e Beta 2 RC, rifiuta il passaggio inverso di serie, codici non crescenti, pacchetti debug, identità differenti e certificati multipli o differenti. Il precedente APK firmato è obbligatorio per ogni aggiornamento. Non usare una chiave nuova per sostituire quella esistente. La CI produce soltanto il candidato non firmato e prova le guardie con doppi SDK esplicitamente sintetici: non certifica la firma reale.

Il manifesto registra SHA sorgente, identificativo visibile, SHA-256 del binario e identità Android. Il successivo gate deve provare sostituzione APK Beta1→Beta2 sullo stesso emulatore con dati sintetici e una chiave effimera di collaudo, mai quella del titolare; nessun APK firmato con tale chiave deve essere distribuito. Successivamente, solo sul candidato promosso e qualificato, firma locale del titolare e verifica di aggiornamento sul dispositivo effettivo, con backup cifrato verificato. Nessuna disinstallazione o reset. Nessun rilascio pubblico o uso di dati reali autorizzato.

## BETA2-UPDATE-05 — Correzione continuità RC3 (16 novembre 2026)

Il predecessore professionale effettivamente installato secondo il collaudo del 12 novembre è Beta 1 RC3: `b726f4a6dc0eb90a066113bee7cceabf29c629a5`, versionCode 10003, artifact unsigned 13950428737 (run 43233573213). La Beta 2 RC1 code 10003 di #281 è tecnicamente qualificata ma non deve essere firmata/installata come aggiornamento RC3. Sostituita da Beta 2 RC2 code 10004, medesima identità e certificato proprietario preesistente. Minimo Beta2 10004 anche nella preparazione e firma; regressione esplicita rifiuta il candidato superato. Riqualificare storage RC3→RC2 e APK esatto RC3→RC2 con certificato effimero. Nessun cambio ai dati o al codice funzionale. Prima della firma reale verificare comunque versione e identità installate, confronto con precedente APK firmato e copia cifrata sintetica. Nessuna disinstallazione, nessun reset, nessun rilascio.

## RD-SCA-30 — Consolidamento del contratto Android (candidato)

`probe-npm.sh install` conserva il lock npm; dopo `cap add` e `cap sync`, `build-contract.py prepare` verifica i tre template Capacitor 8.6.3, calcola l'aggiornamento coordinato AGP 8.13.2 con i 20 vincoli classpath, rifiuta input divergenti e verifica le tre impronte di output. La politica Lint riusa byte per byte il correttivo RD-SCA-29; tutte le cinque invocazioni Gradle delle quattro procedure ufficiali mantengono `--dependency-verification strict` e passano `--init-script ../lint-security.init.gradle`. Non ripetere `cap sync` dopo la preparazione: rigenerare da input bloccati, preparare e verificare nuovamente. Per un'esecuzione locale utilizzare il wrapper verificato, senza modifica delle opzioni di sicurezza.

La verifica del manifesto non sostituisce la governance: le ammissioni aggiuntive sono state autorizzate per collaudo tecnico locale; la proposta consolidata non è un'ammissione produttiva. Restano obbligatori revisione indipendente, inventari effettivi per i grafi pertinenti, qualificazione cumulativa sull'exact SHA e continuità dell'identità/firma. Nessuna modifica funzionale o UX prevista. Non firmare o distribuire RC2 come nuovo rilascio.

## RD-SCA-31 — Evidenze Lint e contratto tassativo delle ricette

Il percorso di confezionamento MOBILE-01 acquisisce separatamente le risoluzioni effettive debug e release (incluse configurazioni detached create da AGP). `lint-inventory.init.gradle` osserva, non forza risoluzioni. Le directory di osservazione devono essere nuove; ogni evento ha un file distinto. `lint-graph-reference.json` deriva dalle 21 osservazioni RD-SCA-30 riprodotte in RD-SCA-30-REV-01: 7 debug e 14 release, cinque grafi Lint completi (69 moduli/181 archi ciascuno). `verify-lint-inventory.py` rifiuta grafi mancanti, duplicati, irrisolti, scollegati, inattesi o divergenti; la numerazione delle configurazioni fa parte del riferimento. Un cambiamento legittimo richiede nuova osservazione e qualificazione, non aggiornamento automatico del riferimento.

Il controllo crea l'inventario CycloneDX delle coordinate Lint effettivamente selezionate e richiede OSV-Scanner 2.7.1 con il digest già qualificato e un archivio Maven OSV integro e recente (al massimo sette giorni dal record più recente; almeno 7275 record, riferimento 1 dicembre 2026). Non interpreta un errore o un'analisi vuota senza prova di caricamento DB e conteggio pacchetti come assenza di avvisi. La CI acquisisce lo scanner esatto e una copia corrente del database ufficiale; la verifica di freschezza e struttura non è attestazione indipendente del contenuto. Risultati, inventario, impronte dei grafi e ricevuta con SHA sorgente e APK sono conservati prima del caricamento dei pacchetti. Gli inventari runtime/Gradle/npm precedenti rimangono invariati. L'osservazione non pretende copertura di tutte le configurazioni o analisi di raggiungibilità.

Il contratto statico sulle cinque invocazioni Gradle delle quattro procedure accetta esclusivamente le opzioni e gli script previsti per ciascuna ricetta; le prove dei due gate MOBILE-01 rifiutano anche condizioni di salto e tolleranza degli errori. Non è un interprete shell generale né un sostituto della revisione dei workflow e dell'isolamento del runner. I tre workflow di collaudo dispositivo mantengono le invocazioni debug protette originali; l'inventario SCA obbligatorio per i pacchetti è responsabilità del workflow di confezionamento MOBILE-01.

Le 831 impronte e i byte della politica Lint restano invariati. Il candidato non costituisce un'ammissione produttiva: restano revisione indipendente, qualifica CI autentica e prove di dispositivo/firma/aggiornamento.
