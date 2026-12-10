# Mi Diario de Inversión

Aplicación web ligera (pensada para PC y móvil) para llevar un sistema de inversión disciplinado en 3 escenarios (Pesimista, Base y Optimista al 10 % anual): **descripción del negocio, tesis de compra, tesis de venta, semáforo de seguimiento y diario cronológico**.

## Privacidad primero

Este repositorio contiene **únicamente el código de la aplicación** (sin datos personales). Toda tu cartera, tu watchlist y tus tesis se guardan exclusivamente en:

1. El almacenamiento local de tu navegador (`localStorage`), y
2. Opcionalmente, en tu propio **Gist secreto (privado) de GitHub** mediante un token personal con permiso `gist` para sincronizar PC y móvil de forma privada y gratuita.

## Uso con GitHub Pages

1. Publica este repositorio con **Settings → Pages → Branch: `main` / `/ (root)`**.
2. Abre la URL resultante en tu ordenador y en tu móvil (puedes instalarla como PWA con *Añadir a pantalla de inicio*).
3. En la pestaña **Sistema & Sync**:
   - Introduce tu **GitHub Personal Access Token** (solo permiso `gist`) y el **ID de tu Gist** (o déjalo vacío la primera vez para crear uno nuevo).
   - También puedes exportar o importar copias de seguridad en formato JSON en cualquier momento.
