# Pruebas y despliegue de revisión

## Ejecución local

```sh
npm ci
npm run build
npm test
```

Las pruebas de navegador usan Chromium (`CHROMIUM_PATH` permite especificar el binario). Interceptan llamadas externas y usan sesiones sintéticas. Las pruebas SQL ejecutan las migraciones en PostgreSQL local con PGlite y una estructura sintética del catálogo, sin credenciales ni registros reales.

## Controles de salida

- El catálogo del Aula permite escrituras de clientes en los perfiles y certificados de origen. En V2, CAEDUC vincula la cuenta confirmada desde Configuración con una referencia de evidencia. Los certificados se revisan por separado mediante fecha, horas y referencia. La carga automática queda protegida hasta que el productor del Aula tenga escritura exclusiva y `cert_data` publique el contrato documentado. La auditoría de la fuente se realiza con su equipo antes del cambio de permisos compartidos.
- El PDF oficial debe configurarse con el sello, firma y logotipo aprobados en el bucket privado. Consulta [la configuración de emisión](supabase/functions/constancia-anual-pdf/README.md). El QR verifica los datos del registro emitido. El PDF por sí solo no equivale a una firma criptográfica.
- Las notificaciones externas de decisiones requieren la configuración y comprobación de su canal transaccional. Los estados y las resoluciones ya son consultables en la aplicación.
- El ensayo de transición parte de un perfil y dos registros del Aula creados antes del corte. Comprueba que el perfil anterior puede presentar una nueva solicitud, que otra cuenta con el mismo número no hereda ese permiso y que se conservan los créditos y las retiradas existentes al sincronizar.

## Alcance de las comprobaciones

| Área | Entorno de verificación |
| --- | --- |
| Captura de solicitud, revisión, permisos, histórico anual, constancia inmutable y revocación | PostgreSQL sintético |
| Enlaces vencidos, recuperación, intercambio OAuth y navegación responsive | Chromium con Supabase simulado |
| Vigencia de un año calendario, cambio de año y emisión el 29 de febrero | Pruebas automatizadas de constancias |
| Confirmación por correo, Brevo, OAuth real, Aula en vivo, Storage institucional | Supabase de pruebas pendiente de conectar |
| Recursos de firma y sello | Carga institucional privada pendiente |

## Vista previa en Vercel

`vercel.json` genera archivos estáticos en `dist/`. La vista previa de Vercel bloquea el host de Supabase de producción. Para probar cuentas y tablas en esa vista, configura `CREDITOS_PREVIEW_SUPABASE_URL` y `CREDITOS_PREVIEW_SUPABASE_ANON_KEY` en el ámbito Preview del proyecto, con un proyecto y clave pública exclusivos de pruebas. Sin ambos valores la vista previa renderiza la interfaz y anuncia que el entorno de datos no está conectado.

Antes de probar autenticación, registra la URL de `auth-callback.html` de la vista previa en Supabase Auth. Configura un remitente SMTP de pruebas en el servicio y usa buzones ficticios. `CREDITOS_AUTH_REDIRECT_URL` es un ajuste de la función `admin-users` para su reenvío institucional. Las claves administrativas pertenecen únicamente al entorno de funciones de Supabase.

## Preparación para una futura salida a producción

1. Generar respaldo verificable de esquema, funciones y datos relevantes, así como inventario de buckets privados y versión de funciones Edge. Registrar el identificador del despliegue previo de Vercel.
2. Replicar esquema y permisos en un proyecto Supabase aislado. Aplicar y verificar las migraciones de Créditos, la integración del Aula y las constancias en el orden de dependencias indicado en `PLAN.md`. Probar con miembros y administradores ficticios antes de habilitar usuarios institucionales.
3. Comparar los totales del historial del Aula antes y después del cambio. Comprobar que los registros existentes conserven sus valores y que las nuevas incorporaciones sigan la regla de evidencia y revisión.
4. Validar el respaldo y ensayar la reversión en pruebas. Si se necesita volver al despliegue anterior, restaurar en coordinación las definiciones y permisos anteriores de las rutas que éste utiliza. Mantener las nuevas constancias, eventos de auditoría y solicitudes ya emitidas como evidencia histórica. Evitar borrar tablas o volver a enlazar cuentas durante la reversión.
5. La preparación de producción requiere aceptación institucional de los recursos gráficos, plantilla final, parámetros académicos y acceso a datos. La rama de revisión y su vista previa se publican por separado de `main`.
