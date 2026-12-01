# Plan de actualización: control quincenal

**Estado: preparación, no autorizado para ejecutar.** No usar en la base de
SistemaContableCSH. No se ha consultado ni modificado la base de destino.
Los resultados de diagnóstico de destino determinan el procedimiento; no se
debe deducir que una migración está instalada solo por existir una tabla.

El alcance de la puesta en marcha es únicamente **personal nuevo y registros
nuevos**. No importar ni conciliar datos históricos en esta etapa. Conservar
los datos antiguos existentes sin borrarlos, sobrescribirlos ni recalcularlos;
las fichas nuevas deben tener fecha de inicio y parámetros con vigencia.

## Esquema de pruebas y reparación

En el proyecto de pruebas confirmado se ejecutó `001 → 002 → 003 → 005 → 004`.
Antes de `006` el encadenamiento resultante es:

| Función | Procedencia y delegación principal |
| --- | --- |
| `hours_commit` | `004`: gestiona `holiday_work`; otros caminos van a `v2`. |
| `hours_commit_v2` | `005`: rectificaciones; delega a `v3`. |
| `hours_commit_v3` | `003`: clasificaciones/autorizaciones; delega a `v1`. |
| `hours_commit_v1` | `001`: operación transaccional y protección de cierres. |

La ruta `holiday_work` de `004` llama directamente a `v1`. Cuando `004` quedó
por fuera de `005`, esa ruta no pasaba por la validación de coherencia de la
lista de rectificaciones de `005`. Esto no demuestra que haya alterado una
rectificación —`v1` no escribe esa tabla—, pero es una diferencia de integridad.

`006_rectification_guard.sql` agrega un control exterior para las operaciones
que no son rectificaciones y revoca el acceso directo a la función anterior.
En orden normal, `006 → 005 → 004 → 003 → 001`; en el orden aplicado en
pruebas, `006 → 004 → 005 → 003 → 001`. Los nombres internos quedan
distintos: después de `006`, `hours_commit_v4` es la función exterior anterior.
`006` se aplicó al Supabase de pruebas con el orden observado
`001→002→003→005→004→006`. Se confirmó la guardia exterior sin cambiar la
revisión y se repitieron las pruebas reales de permisos, concurrencia,
aceptación de $577,50, feriado, rectificación y auditoría usando fichas
sintéticas nuevas. No se ha aplicado al destino.

En bases PGlite nuevas se probaron las secuencias `001–006` y
`001→002→003→005→004→006`: el cambio de la lista de rectificaciones en
una operación de feriado fue rechazado, la revisión no cambió y el feriado
válido se aceptó. La batería SQL normal también probó roles, auditoría,
aprobaciones y protección de cierres. PGlite no reemplaza Supabase real.
Las pruebas cloud comparan los cuerpos JSON previos de fichas, jornadas,
cierres y rectificaciones con los posteriores y no vacían la base. La función
original `001` actualiza `providers.updated_at` al guardar instantáneas incluso
si el cuerpo de la ficha no cambia: esa metadata no está cubierta por dicha
comparación. No se ha repetido la aceptación cloud en un proyecto con el orden
normal `001→002→003→004→005→006`; ese orden se ha probado en PGlite.

## Identificación de versión

No existe aún un commit que identifique esta versión: la base Git de trabajo
es `320145d` y hay cambios sin confirmar, incluidos archivos nuevos. La
aplicación fuente (`app/`, `lib/`, `public/`, `package.json`,
`package-lock.json`, `next.config.ts`, `tsconfig.json`) tiene esta huella:

`SHA-256 da1e9b04e1e8030f4956738ce3ed396b6b884147345ea0940ecd82ba1096fbdf`

Se calcula ordenando rutas con `/`, concatenando cada ruta UTF-8, un byte NUL,
el contenido del archivo y otro NUL, y aplicando SHA-256 al resultado. Esta
huella incluye la validación adicional que impide eliminar la fecha de inicio
de fichas con vigencias y permite configurar horarios mensuales superiores a
ocho horas netas por día. Este último cambio se ha probado localmente, pero
es posterior a la aceptación cloud con `006` y aún requiere validación en
Supabase aislado antes del despliegue.
El commit futuro debe fijar los archivos exactos de aplicación, migraciones,
pruebas y documentación, y repetirse la validación sobre ese commit y sus
dependencias antes de etiquetarlo como candidato.

## Inventario de destino: solo lectura

Un responsable debe comprobar visualmente la referencia del proyecto en
Supabase antes de conectarse. No consultar ni pegar claves, datos personales,
contraseñas o contenido de `body`. Ejecutar por separado:

```sql
select
  to_regclass('public.hours_revision') is not null as revision_001,
  to_regclass('public.providers') is not null as providers_001,
  to_regclass('public.work_days') is not null as work_days_001,
  to_regclass('public.settlements') is not null as settlements_001,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'work_days'
      and column_name = 'calculation_version'
  ) as column_002,
  to_regclass('public.attendance_decision_audit') is not null as audit_003,
  to_regclass('public.settlement_rectifications') is not null as rectifications_005,
  to_regclass('supabase_migrations.schema_migrations') is not null as ledger_disponible;
```

```sql
select p.proname,
  pg_get_function_identity_arguments(p.oid) as argumentos,
  position('holiday_work' in pg_get_functiondef(p.oid)) > 0 as tiene_feriados,
  position('Rectifications are append-only' in pg_get_functiondef(p.oid)) > 0 as tiene_guardia_rectificaciones,
  position('attendance_decision_audit' in pg_get_functiondef(p.oid)) > 0 as tiene_auditoria_asistencia
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('hours_snapshot', 'hours_commit', 'hours_commit_v1',
    'hours_commit_v2', 'hours_commit_v3', 'hours_commit_v4')
  and p.prokind = 'f'
order by p.proname, argumentos;
```

```sql
select c.relname, c.relrowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('profiles', 'hours_revision', 'providers', 'work_days',
    'settlements', 'provider_versions', 'hours_audit',
    'attendance_decision_audit', 'settlement_rectifications')
order by c.relname;
```

Si `ledger_disponible` es verdadero y se cuenta con permisos, consultar
`select version, name from supabase_migrations.schema_migrations order by version;`.
El historial puede no registrar SQL ejecutado manualmente: contrastarlo con los
objetos, firmas y definiciones reales. La presencia de funciones o de texto
no prueba por sí sola que el esquema esté íntegro. Cualquier estado parcial,
cadena inesperada, políticas distintas o función homónima exige un plan
específico probado sobre copia; detenerse y no reejecutar `001` ni otra
migración por intuición.

## Respaldo, restauración y punto de retorno

1. Programar mantenimiento y bloquear escrituras de todos los clientes y
   procesos, incluido el importador. Confirmar que ninguna instancia vieja
   pueda escribir. Registrar hora, referencia, revisión y versión desplegada.
2. Obtener respaldo consistente y recuperable del PostgreSQL del proyecto,
   incluyendo esquema, funciones, permisos, RLS, datos, perfiles, auditoría,
   rectificaciones y las dependencias de Auth necesarias. Confirmar alcance y
   retención del backup/PITR según el plan de Supabase contratado; no asumir
   que cubre por sí solo usuarios, configuración de Auth, Storage o secretos.
   Exportar por separado lo necesario de configuración/Auth/Storage y conservar
   configuración Vercel, versión de Node y referencias de secretos en un
   gestor seguro. No pegar secretos ni datos en tickets, capturas o Git.
3. Restaurar una copia en un proyecto **distinto** y comprobar integridad:
   esquemas, políticas y funciones; conteos y totales agregados; revisiones,
   cierres y pagos protegidos; perfiles y autenticación; permisos; auditoría y
   rectificaciones. Documentar versión, momento restaurado, comprobaciones,
   responsables y tiempo real de recuperación. Mantener cifrados y restringidos
   el backup y la restauración; eliminar la copia solo con autorización.
4. Si no se puede restaurar y verificar una copia, **no actualizar**. El JSON
   descargable y el importador para base vacía no son sustitutos de un backup
   íntegro ni un procedimiento de restauración sobre una base activa.

Si falla cualquier paso, mantener el mantenimiento y bloquear escrituras.
Recoger evidencia sin secretos, no reintentar migraciones ni borrar tablas.
Si aún no hubo cambios de esquema, recuperar el despliegue anterior solo tras
comprobar que apunta a la base correcta. Si hubo cambios, una reversión de
Vercel **no revierte PostgreSQL**: no volver a abrir la aplicación antigua
hasta demostrar compatibilidad con el esquema actualizado en una copia.
Si es necesario volver al punto anterior, acordar el punto de recuperación,
las operaciones posteriores afectadas y obtener autorización para restaurar
en una instancia separada y hacer un cambio controlado de conexión. No
sobrescribir la base existente ni perder pagos/operaciones posteriores sin
decisión expresa. Validar autenticación, conteos y cierres antes de reabrir.

## Commit candidato y actualización coordinada

No se ha creado, preparado en el índice ni subido un commit. Propuesta:
incluir explícitamente los cambios de `app/`, `lib/`, `package.json`,
`scripts/import-local.mjs`, `supabase/migrations/002_*` a `006_*`,
las pruebas modificadas/nuevas y esta documentación; revisar el cambio
generado `next-env.d.ts` antes de incluirlo. Conservar `001` intacta.
Ejecutar `git diff --check`, revisar índice con `git diff --cached`, verificar
`git status --ignored` y usar un escáner de secretos antes de confirmar. Nunca
añadir `.env*` salvo `.env.example`, `data/`, respaldos, capturas o credenciales.
Los archivos locales de pruebas están ignorados; la búsqueda de los valores
de prueba en los candidatos no halló coincidencias, pero no es un escaneo
integral ni comprueba secretos históricos.

Una vez aprobado el candidato y evaluada la diferencia de orden entre el entorno
de pruebas y el destino:

1. Confirmar commit, huella, lockfile y Node compatibles, revisión y referencia
   de cada proyecto; construir y probar ese commit en entorno aislado.
2. Completar inventario de destino y decidir por escrito las migraciones
   exactas según su estado. Si allí solo existe `001` íntegra, el orden
   previsto es `002 → 003 → 004 → 005 → 006`, cada una una sola vez. Si el
   estado es distinto o parcial, no improvisar: preparar y probar un plan
   específico. Aplicar solo después de aprobación y respaldo restaurable.
3. Con escrituras detenidas, aplicar las migraciones aprobadas, comprobar
   firmas, roles/RLS, revisión y datos originales. Registrar resultados sin
   exponer datos. No ejecutar importaciones, conciliaciones históricas ni
   recalcular cierres.
4. Desplegar en Vercel el commit candidato exacto y variables del destino,
   verificando que ninguna clave de servicio sea pública. Mantener la
   aplicación en mantenimiento durante la coordinación; no usar previews
   contra datos reales.
5. Antes de reabrir, comprobar autenticación y denegaciones de roles, lectura
   de cierres/pagos existentes y ausencia de cambios inesperados; revisar logs
   sin secretos. Las escrituras y el caso de $577,50 se prueban en el entorno
   aislado, no inventando jornadas en destino. Confirmar explícitamente que las
   fichas antiguas sin vigencias verificadas continúan bloqueadas.
6. Reabrir solo con aprobación del responsable y monitorear errores, auditoría
   y concurrencia. Ante fallos, aplicar el procedimiento de recuperación.
