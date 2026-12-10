// ---------------------------------------------------------------------------
// 404 para cualquier ruta de la API que no exista.
// Devuelve JSON (no HTML) para que el cliente siempre parsee lo mismo.
// ---------------------------------------------------------------------------
export default function notFound(req, res) {
  res.status(404).json({
    error: {
      code: 'not_found',
      message: `No existe la ruta ${req.method} ${req.originalUrl}`,
    },
  })
}
