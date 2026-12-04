# RD-SCA-14 — Riproduzione delle evidenze originali

Candidato applicativo 4301ac522606600ef060490fdcd4f21e982941b7; fascicolo revisionato 7d336fd45f88ae5ec44a27d41dcf0d84d68174dc. PR #417, Draft, NO MERGE. Esito indipendente: tre HOLD, non difetti strutturali del manifesto. Nessuna ammissione.

## Riproduzione senza esecuzione dei componenti
Gli originali ZIP integrali (5) sono conservati nel fascicolo Library, cartella originals/. Il registro originals-index.json indica i cinque artefatti GitHub originali, ancora disponibili al controllo, con scadenza 3 dicembre 2026 UTC. Usare le ricevute originali; per accesso autenticato, scaricare gli ZIP dagli URL indicati (salvare con il nome filename). Non assumere accesso al download autenticato da parte di Codex. Dopo la scadenza, usare gli originali nella Libreria; non ricreare archivi con hash dichiarato identico.

```
python3 verify_originals.py --archives ../originals --output /tmp/rd-sca14-maven.json
python3 test_verify_originals.py
# Se è disponibile la rete autorizzata, scaricare solo 78 file Google in una nuova directory:
python3 acquire_google.py --archives ../originals --destination /tmp/rd-sca14-google --output /tmp/rd-sca14-google.json
python3 verify_originals.py --archives ../originals --google-dir /tmp/rd-sca14-google --output /tmp/rd-sca14-all.json
```
Dipendenze: Python 3 e GnuPG; nessun eseguibile Maven, Gradle o Android. La prima verifica è stata eseguita effettivamente: 5 archivi esatti e 212 membri verificati, 54/54 hash e firme matematicamente validi, scope del riferimento AndroidX corrispondente. Otto test del validatore (7 rifiuti e un caso positivo). acquire_google.py è una procedura derivata dal controllo remoto eseguito sui 78 artefatti, con sintassi verificata ma non eseguita end-to-end in questo ambiente; la receipt Google è una trascrizione, non una prova firmata. Il controllo remoto ha letto 47.693.715 byte da Google, 78/78 hash e dimensioni. La verifica locale di 78 ricevute non è rilettura dei file originali Google.

## Nuova distinzione fiduciaria
54 firme Maven: 27 con SHA-256/SHA-512 senza avvisi di scadenza; 23 firme Netty con SHA-1 senza avvisi di scadenza; 4 firme storiche SHA-512 con avvisi di scadenza. La corrispondenza dei SHA-256 degli artefatti non equivale alla robustezza dell'algoritmo di firma. Non si può attribuire fiducia amministrativa, prova di revoca globale, data indipendente o autenticità da una sola firma debole. Non attribuire automaticamente FAIL ai 23 file: richiedere riscontri ulteriori con digest moderni e fonte attendibile. Per i quattro storici, richiedere un criterio alternativo esplicito, non deroghe o sostituzioni non qualificate. Google: coerenza con editore, non seconda autorità. Verifica dei tre gruppi e decisione fiduciaria ancora necessarie. Non applicare il manifesto proposto al prodotto. Nessun Gradle strict completo o build Android eseguito.

## Revisione
Originali, firme, chiavi pubbliche e riferimento AndroidX esatto sono negli ZIP conservati; non pubblicare cache, binari o UID personali non necessari nel repository. Il revisore può scaricare gli archivi GitHub finché disponibili e riprodurre le verifiche. La disponibilità degli archivi da parte di Codex resta da accertare; non chiudere i rilievi sulla sola base della receipt. Rapporto: https://github.com/antoniocorsano-boop/registro-docente/pull/417#pullrequestreview-6145827929 .
