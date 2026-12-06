# Licenze e attribuzioni degli asset

## Font

- **Geist Sans e Geist Mono**: forniti dal pacchetto npm `geist` e incorporati localmente in `app/fonts`. Verificare la licenza del pacchetto prima della distribuzione.
- **Ethnocentric**: caricato da `db.onlinewebfonts.com` in `app/globals.css`. Il font non viene modificato da questa attività; prima della pubblicazione verificare di avere una licenza valida per il web e, preferibilmente, conservare una copia della licenza nel progetto.

## Immagini, loghi e fotografie

Gli asset in `public/images` devono essere pubblicati solo se Volleyball San Martino possiede i diritti o dispone dell&apos;autorizzazione all&apos;uso. Per ogni asset di terzi registrare qui, o in un inventario collegato, autore, fonte, licenza, eventuale attribuzione e data di verifica.

I loghi degli sponsor e le fotografie di persone richiedono inoltre l&apos;autorizzazione del rispettivo titolare e, quando applicabile, delle persone ritratte.

## Librerie

- **face-api** (`post-generator/assets/modelli/face-api.esm.js` e modello `ssd_mobilenetv1`): libreria `@vladmandic/face-api` 1.7, licenza MIT (© Vladimir Mandic, basata su face-api.js di Vincent Mühler, MIT). Usata dal generatore dei post per inquadrare automaticamente le foto sui volti.

Le dipendenze software sono accompagnate dalle rispettive licenze nei metadati di `package-lock.json`. Prima del deploy eseguire una verifica delle licenze delle dipendenze e conservare gli avvisi richiesti dai relativi progetti.