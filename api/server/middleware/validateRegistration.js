function validateRegistration(req, res, next) {
  if (req.invite) {
    return next();
  }

  return res.status(403).json({
    message: 'Registration is not allowed.',
  });
}

module.exports = validateRegistration;
