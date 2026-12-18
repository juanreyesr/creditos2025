# Registro de cambios

## Créditos Académicos 2.0 · rama de revisión

- Vínculo automático del número de colegiado: al emitir una constancia o completar el perfil, el sistema consulta el directorio del CPG y vincula la cuenta sin aprobación manual. Una sola cuenta verificada por número; las cuentas previas conservan su número y CAEDUC puede corregir un vínculo.
- Navegación de colegiado, historial por año académico, asistente de registro y vista de solicitudes.
- Revisión de créditos manuales y exclusiones del Aula con trazabilidad. El año se determina mediante la fecha académica.
- Constancias anuales con datos congelados en la emisión, verificación QR, revocación y vigencia de un año calendario en Guatemala.
- Tratamiento explícito de certificados del Aula que carecen de fecha u horas respaldadas.
- Confirmación y recuperación de cuenta con tratamiento explícito de enlaces vencidos. Reenvío de confirmación mediante Supabase Auth.
- Compilación estática para Vercel, configuración aislada para vistas previas y pruebas reproducibles con PostgreSQL y Chromium.
