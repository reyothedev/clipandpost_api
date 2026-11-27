/**
 * Health check controller
 * GET /api/health
 */
export const getHealth = (req, res) => {
  res.status(200).json({
    success: true,
    message: 'ClipAndPost API is running',
    timestamp: new Date().toISOString()
  });
};
