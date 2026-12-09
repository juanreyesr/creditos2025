# Annual certificate PDF function

Deploy the `constancia-anual-pdf` Supabase Edge Function with JWT verification enabled. It accepts a member access token and certificate UUID, checks the UUID against that member's private certificate list, then returns only the assembled PDF. It never returns a seal, logo, or signature file as a separate response.

## Required private assets

Create a private Storage bucket (suggested name: `official-certificate-assets`) with public access disabled and no `SELECT` policy for `anon` or `authenticated`. Upload approved files using an authorized administrative process:

- Official institutional logo, PNG or JPEG.
- Approved CAEDUC seal, PNG or JPEG.
- Authorized coordinator signature, PNG or JPEG.

Set these function secrets outside source control:

- `CERTIFICATE_ASSETS_BUCKET`
- `CERTIFICATE_LOGO_PATH`
- `CERTIFICATE_SEAL_PATH`
- `CERTIFICATE_SIGNATURE_PATH`
- `CERTIFICATE_PUBLIC_BASE_URL` (the stable production origin containing `verificar.html`)
- Supabase function credentials: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`

The Edge Function downloads assets with its service role and embeds them directly into the PDF. Do not create public object URLs or add the asset files to the app's public assets directory. Rotate the signing credential if it is ever exposed, and audit asset replacement through an administrator controlled path.

## Remaining document risk

The seal and signature are embedded as PDF image objects. A recipient of an official PDF can extract those images from the PDF. The source files remain private, but delivering a signed document necessarily exposes its rendered marks to the recipient. For stronger extraction resistance, a future renderer can rasterize the completed page into a flattened PDF after PDF generation.

The function returns HTTP 503 until all approved media and the public verification base URL are configured. This prevents an unsigned or seal-free PDF from being presented as the final official certificate.
