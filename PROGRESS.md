# Avance de Créditos Académicos 2.0

## Base de trabajo

- Rama `feature/creditos-academicos-v2`, a partir de `fe707c6`.
- Auditoría y arquitectura con GPT-6.2 Astra. GPT-6 Luna implementó módulos de interfaz, datos, Aula y constancias. Tras el límite de uso de los subagentes, la integración, los controles finales y la verificación continuaron en el agente principal.
- La aplicación de origen usa HTML, CSS y JavaScript estáticos. Se conservan las rutas y los clientes de Supabase existentes para evitar una migración de plataforma simultánea.
- Se identificó el proyecto Vercel `creditos2025-8afc` por su dominio `caeducgt.org`. La conexión de Supabase muestra únicamente el proyecto compartido de producción.
- La auditoría remota se limitó a metadatos, reglas y agregados. Las pruebas con escritura usan datos ficticios en una base local.

## Recursos institucionales

- Logotipo oficial incorporado desde el sitio del Colegio. El PDF `col.2066.pdf` se consultó para la composición gráfica y se mantiene fuera del repositorio.
- El sello y la firma llegaron como imágenes en el chat. Su incorporación requiere los originales PNG como archivos y el almacenamiento privado descrito en la documentación de despliegue. La firma se reserva para la emisión autorizada.

## Verificación y pendientes

- Consultar [TESTING.md](TESTING.md) para el estado de cada flujo y [PLAN.md](PLAN.md) para las decisiones técnicas.
- Se necesita un Supabase de pruebas con esquemas de Aula y Créditos, cuentas ficticias, redirecciones Auth y SMTP de pruebas para la validación con servicios reales.
- El Aula requiere validación de CAEDUC mientras su fuente permita escrituras de clientes o falte evidencia de finalización. El vínculo de un colegiado requiere confirmación de correo y vinculación institucional. Se preserva el historial de la cuenta original.
