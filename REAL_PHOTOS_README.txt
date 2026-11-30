THREADKART - REAL PRODUCT PHOTOGRAPHS
====================================

This folder contains the ThreadKart project from the uploaded ZIP plus a helper script.

IMPORTANT: The ZIP does NOT contain 500 downloaded photographs yet. The execution environment
used to prepare this folder has no outbound internet access, so the images must be fetched from
your Windows computer. The project already includes a downloader that uses Openverse and filters
for licences allowing commercial use and modifications. It records photographer/source/licence
information in database/seeds/photos/CREDITS.json.

HOW TO FETCH PHOTOS (Windows)
-----------------------------
1. Extract this ZIP fully.
2. Open the extracted 'threadkart' folder.
3. Right-click GET_REAL_PHOTOS.ps1 and choose 'Run with PowerShell'.
   Alternatively, open PowerShell in this folder and run:
       Set-ExecutionPolicy -Scope Process Bypass
       .\GET_REAL_PHOTOS.ps1
4. Keep the internet connection active until the script finishes.
5. It attempts every image slot in the catalogue and reports the number of credited unique
   photographs actually downloaded. The catalogue has 595 image slots in total: 213 ready-made
   garment colour images and the remaining fabric-by-the-metre product images. Therefore, do not
   interpret 595 as 595 ready-made dress photos. The script never fabricates a download count.
6. If fewer than 500 photos are found, run it again later or configure PEXELS_API_KEY in the
   root .env file. The project supports a Pexels API key; the key is read from .env and is not
   printed or stored in the photo credits. Without a key, the downloader uses Openverse.
7. To make the frontend/backend use the downloaded images, the script can run 'npm run db:seed'
   after you confirm the database is running and .env points to the intended database. You can
   also run that command manually from this project root after fetching the photos.

The photo downloader keeps existing credited photos on later runs and avoids reusing the same
source photo for multiple image slots. The original illustration files remain as fallbacks for
searches where no suitable photo is found.

DATABASE SAFETY
---------------
The seed script is documented as replacing sample sellers and their sample catalogue data while
preserving real sellers, customers, and orders. Still, make sure .env points to the intended local
database before agreeing to the seed step. Do not run demo:reset for this task.

PROJECT ROOT
------------
Run all npm commands from the folder containing this file and package.json.
