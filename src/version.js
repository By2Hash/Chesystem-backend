// ---------------------------------------------------------------------------
// Versión del paquete, para mostrarla en los endpoints de estado.
// ---------------------------------------------------------------------------
import pkg from '../package.json' with { type: 'json' }

export const SERVICE = 'chesystem-api'
export const VERSION = pkg.version
