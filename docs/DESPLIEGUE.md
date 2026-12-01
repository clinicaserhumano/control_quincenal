# Supabase + Vercel · Quincena CSH

> **Guía histórica:** las instrucciones de migración, cierre y permisos de este
> documento no describen la versión actual. Para una actualización existente,
> usa `docs/PLAN_ACTUALIZACION.md`; no ejecutes `001` de nuevo.

## 1. Crear un proyecto independiente

Crear un proyecto **nuevo** en Supabase, separado de SistemaContableCSH.
No ejecutar esta migración en la base contable.

En SQL Editor ejecutar una sola vez:

`supabase/migrations/001_hours.sql`

La migración crea personal, jornadas, cierres, perfiles, historial de parámetros
y auditoría. Conserva la estructura JSON original por registro para importar sin
recalcular el historial, con claves foráneas e índices únicos relacionales.
Todas las tablas tienen RLS. Solo el servidor puede ejecutar las funciones
de lectura/escritura; el navegador no recibe la clave privilegiada.

## 2. Crear los usuarios

En Authentication → Providers → Email, desactivar **Allow new users to sign up**.
Crear usuarios desde el panel administrativo de Supabase, con una contraseña
temporal segura y correo confirmado. No hay formulario público de registro.
Configurar límites de autenticación y, si está disponible, protección contra
contraseñas filtradas. Para producción configurar SMTP antes de usar invitaciones
o recuperación por correo.

Copiar el UUID del primer usuario y ejecutar en SQL Editor:

```sql
insert into public.profiles(id, role)
values ('UUID_DEL_ADMINISTRADOR', 'admin');
```

Para un operador:

```sql
insert into public.profiles(id, role)
values ('UUID_DEL_OPERADOR', 'operator');
```

- **Administrador:** personal, horarios, registro, cierres y confirmación de pagos.
- **Operador:** consulta personal y liquidaciones, registra/edita/elimina jornadas
  abiertas; no cambia parámetros financieros, cierra ni confirma pagos.
- No existe autoservicio de roles. Se administran desde Supabase SQL Editor.
- Para deshabilitar un usuario:

```sql
update public.profiles set active = false where id = 'UUID_DEL_USUARIO';
```

El servidor comprueba sesión y perfil activo en cada operación. Las cookies son
HttpOnly y se renuevan desde los endpoints del servidor.

## 3. Configurar las variables

Copiar `.env.example` como `.env.local` y completar:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://TU-PROYECTO.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=CLAVE_PUBLICABLE
SUPABASE_SERVICE_ROLE_KEY=CLAVE_SERVICE_ROLE
HOURS_STORAGE=supabase
```

Las claves están en la configuración API del proyecto. La clave `service_role`
es **secreta**: nunca usar prefijo NEXT_PUBLIC, pegarla en el chat, publicarla,
ponerla en capturas ni subir `.env.local` a Git.

El acceso público solo sirve para identificar el proyecto y autenticar:
no concede acceso anónimo a las tablas. Las escrituras pasan por el servidor,
se autorizan por rol y se confirman con bloqueo transaccional de revisión en PostgreSQL.

## 4. Importar los datos existentes (opcional)

1. Detener las escrituras en la aplicación local anterior.
2. Guardar una copia externa de `data/horas.json` y su `.bak`.
3. Validar sin escribir:

```powershell
node scripts/import-local.mjs
```

4. Con `.env.local` configurado y un administrador activo, importar:

```powershell
npm run import:local -- --confirm --actor UUID_DEL_ADMINISTRADOR
```

Se puede indicar `--file "C:\ruta\respaldo.json"`.
La importación es transaccional y solo funciona en una base vacía, revisión 0.
No borra ni modifica archivos locales. Preserva identificadores, fechas,
tarifas, cierres e importes históricos. No importa usuarios ni contraseñas.
La revisión de concurrencia en la base nueva comienza en 1.

Las jornadas antiguas sin `regularMinutes` conservan su fórmula original.
Los nuevos registros mensuales separan horas adicionales no liquidadas.
No alterar a mano un cierre importado para adecuarlo a reglas nuevas.

## 5. Comprobar localmente

Requiere Node.js 22.18+ (usar Node 22 LTS también en Vercel).

```powershell
npm ci
npm test
npm run lint
npm run build
npm run dev
```

Abrir `http://127.0.0.1:3001`, iniciar sesión con un usuario creado y comprobar:

- administrador y operador con permisos diferentes;
- que sin sesión `/api/data` devuelve 401;
- un perfil inactivo no accede;
- ambos cierres de un mes completo suman el sueldo;
- dos ventanas no sobrescriben cambios simultáneos;
- liquidaciones cerradas no se editan;
- cierre y pago dejan auditoría.

Las pruebas SQL automáticas usan PostgreSQL en memoria (PGlite), sin red,
usuarios reales ni cambios en Supabase. No sustituyen la prueba de aceptación
con Supabase Auth y Vercel configurados.

## 6. Publicar en Vercel

1. Subir este proyecto a un repositorio **privado**, sin `data/`, `.env.local`
   ni respaldos.
2. Crear un proyecto Vercel independiente e importar el repositorio.
3. Framework: **Next.js**, Node.js **22.x**, build `npm run build`.
4. Agregar las cuatro variables del punto 3 a Production.
5. Para Preview, preferir otro proyecto Supabase de pruebas; no conectar previews
   de código no confiable a la base productiva ni exponerles su clave secreta.
6. Desplegar. Configurar el dominio final en Authentication → URL Configuration
   → Site URL de Supabase y los redirects necesarios si luego se usan emails.
7. Verificar inicio/cierre de sesión y operaciones con ambos roles.

No configurar `HOURS_STORAGE=local` en Vercel: la aplicación ignora ese modo
cuando detecta Vercel y **nunca** guarda datos en su disco efímero.

## Cálculo y límites

- Lunes a viernes, 8 h netas/día y 40 h/semana en modalidad mensual.
- Tarifa = sueldo / horas programadas del mes real; febrero y bisiestos incluidos.
- Quincenas 1–15 y 16–fin de mes. Debe cerrarse primero la primera.
- Descansos sin registro no descuentan sueldo.
- Las horas adicionales o de fin de semana de registros mensuales nuevos se
  identifican aparte y no se pagan automáticamente hasta acordar su regla.
- Un registro faltante figura pendiente, no como falta confirmada. El administrador
  puede cerrar un período incompleto tras una advertencia; no hay descuentos de
  nómina automáticos por ausencia.
- Un mes con todas sus jornadas ordinarias completas y tarifa consistente suma
  exactamente el sueldo: el segundo cierre compensa como máximo un centavo.
- Cambios de parámetros financieros requieren cerrar ambos períodos de los meses
  con jornadas. El historial de parámetros en Supabase conserva fecha de registro,
  usuario y revisión; no permite programar incrementos con vigencia futura todavía.
- No se calcula legislación laboral: feriados remunerados, permisos, vacaciones,
  recargos, beneficios, IESS y retenciones requieren reglas adicionales.
- Confirmar un pago registra un hecho; no transfiere dinero.

El intercambio de datos sigue usando una instantánea global con control de
revisión, adecuado para un equipo pequeño. Un volumen grande requerirá paginación
y operaciones por registro para evitar cargas completas en cada guardado.

## Respaldo y operación

Descargar un respaldo JSON regularmente y guardarlo en una ubicación segura;
contiene datos personales y financieros. Configurar las copias de seguridad
de Supabase según el plan contratado y comprobar su restauración.
El importador no restaura encima de una base con actividad: recuperar allí requiere
un procedimiento administrativo de backup/restore, no borrar tablas a mano.

Para seguir trabajando exclusivamente en el equipo sin Supabase, configurar
explícitamente `HOURS_STORAGE=local` en `.env.local`. Ese modo no tiene usuarios,
solo es para uso local y pruebas, y nunca debe publicarse en una red.
