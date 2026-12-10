export default function errorHandler(err, req, res, next) {
  const status = err.status || 500
  res.status(status).json({
    error: {
      code: err.code || 'internal_error',
      message: err.message || 'Error interno del servidor',
      stack: err.stack,
    },
  })
}
