# Quincena · Ser Humano

Aplicación independiente basada en la identidad visual del sistema contable CSH, preparada para **Supabase + Vercel**. No modifica ni se conecta al sistema original ni a su base de datos.

**Configuración, usuarios, importación y despliegue:** [docs/DESPLIEGUE.md](docs/DESPLIEGUE.md).
Ejecutar la migración `supabase/migrations/001_hours.sql` en un proyecto Supabase nuevo y configurar `.env.local` a partir de `.env.example`.

## Inicio

Requiere Node.js 22.18+ (recomendado 22 LTS) y npm. Antes de iniciar, configurar Supabase y crear un usuario con perfil activo.

```powershell
cd C:\Users\Diseño\Desktop\SistemaHorasQuincenalCSH
npm ci
npm run dev
```

Abrir **http://127.0.0.1:3001** e iniciar sesión. También se puede ejecutar `INICIAR.cmd`.
Para conservar el uso local anterior, configurar explícitamente `HOURS_STORAGE=local`; ese modo no incluye autenticación y nunca se permite en Vercel.

Para usar la compilación de producción:

```powershell
npm run build
npm start
```

## Uso

1. El administrador crea un prestador: nombre, identificación, cargo, sueldo y horario. En modalidad mensual: lunes a viernes, 8 horas netas diarias y 40 semanales.
2. Seleccionar prestador, mes y quincena.
3. Pulsar un día del calendario, ajustar entrada, salida, almuerzo y observación, y guardar.
4. Revisar el acumulado. Se puede exportar el detalle.
5. Desde el último día del período, cerrar la quincena. El cierre es definitivo y protege sus registros. Verificar antes que estén todas las jornadas.
6. En Liquidaciones, imprimir el comprobante y marcar como pagada cuando se haya realizado el pago. **No se transfieren fondos.**

El calendario no marca automáticamente asistencia: muestra el horario habitual, pero solo las jornadas guardadas cuentan como trabajadas. Un registro faltante se muestra pendiente, no como falta confirmada. En modalidad mensual, las horas adicionales y de descanso nuevas se guardan aparte, sin remuneración automática. No se admite asistencia futura.

## Reglas de cálculo

- Primera quincena: 1–15. Segunda: 16–último día del mes.
- Calendario real con 28, 29, 30 o 31 días y años bisiestos.
- Almuerzo predeterminado: 30 minutos por día, editable en el horario y en cada registro. Es tiempo no remunerado.
- Horas netas = salida − entrada − almuerzo. Las jornadas deben terminar el mismo día.
- **Sueldo mensual según calendario**: tarifa = sueldo mensual ÷ horas netas programadas en ese mes. Un mes trabajado completo conforme al horario equivale al sueldo mensual, independientemente de la longitud del mes. Las dos quincenas pueden tener valores distintos porque pueden contener diferente cantidad de jornadas.
- **Tarifa fija por hora**: permite registrar directamente el precio/hora como en el sistema base.
- Valor mensual = suma de minutos ordinarios × tarifa / 60. Las horas adicionales se muestran sin liquidación automática. Se conservan los decimales de tarifa y se redondea al cerrar, no cada fila. Un mes completo con tarifas consistentes suma exactamente el sueldo: el segundo cierre compensa cualquier centavo de redondeo.
- Cada jornada guarda la tarifa vigente al crearla. Editar sus horas no cambia su tarifa. Es necesario cerrar ambas quincenas de los meses con registros antes de cambiar sueldo, modalidad u horario.
- Un cierre conserva nombre, identificación, jornadas, tarifas, total y fecha. No hay duplicación del mismo prestador/quincena ni edición posterior al cierre.
- Jornadas históricas sin separación de minutos ordinarios conservan su regla de cálculo. La modalidad de tarifa fija sigue pagando todas las horas registradas a la tarifa configurada. No calcula recargos legales, feriados remunerados, vacaciones, beneficios, impuestos, retenciones ni descuentos. No es una nómina legal.

## Datos y respaldos

En modo Supabase, los datos se guardan en PostgreSQL con RLS y escrituras transaccionales. Cada guardado comprueba la revisión bajo bloqueo de base de datos para evitar sobrescribir cambios desde otras ventanas o instancias de Vercel. El personal tiene historial de parámetros y las operaciones dejan auditoría.

Solo en modo local explícito, los datos se guardan **en disco del servidor local**, en `data/horas.json`, no en localStorage. `data/horas.json.bak` conserva la versión anterior a la última escritura; la cola local admite un solo proceso.

El administrador puede usar «Descargar respaldo» y guardar el archivo fuera del equipo. Para importar un respaldo a Supabase vacío, seguir la guía de despliegue. **Solo para restaurar en modo local:**

1. Detener la aplicación.
2. Copiar la carpeta `data` actual a una ubicación segura.
3. Reemplazar **únicamente** `data/horas.json` con el JSON descargado por esta aplicación.
4. Iniciar de nuevo y comprobar los datos.

No borrar `data` al actualizar el código. No publicar respaldos ni datos personales en Git.

## Alcance

En Supabase + Vercel incluye sesión con cookies HttpOnly y roles administrador/operador. No hay registro público en la interfaz; deshabilitar también el registro en Supabase Auth. Las claves secretas se configuran únicamente en servidor.

El modo Supabase requiere Internet. El modo local es exclusivamente para un equipo y un proceso, escucha en `127.0.0.1` y puede operar sin servicios externos. Las tipografías son del sistema.

## Verificación

```powershell
npm test
npm run lint
npm run build
npm run test:integration
npm run test:auth
```

Pruebas: ciclo gregoriano completo de 400 años, sueldo entre quincenas, pendientes, horas adicionales, almuerzo, tarifa fija, historial y redondeo. Las pruebas PostgreSQL en memoria verifican la migración, RLS de perfiles, RPC restringidas, duplicados, conflictos de revisión y protección de cierres.

La prueba de integración usa Playwright y una base temporal aislada. Requiere Chromium (`npx playwright install chromium`). Comprueba guardado en disco, respaldo, bloqueos y el flujo completo de calendario en escritorio y móvil. Las capturas se guardan en `.test-artifacts/`.
