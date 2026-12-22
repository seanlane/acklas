// src/pages/NotFound.js
import React from 'react';
import { Link } from 'react-router-dom';

const NotFound = () => {
  return (
    <div style={{ maxWidth: 640, margin: '0 auto', padding: 16, textAlign: 'center' }}>
      <h2 style={{ fontSize: 28, fontWeight: 700, marginBottom: 12 }}>404 - Page Not Found</h2>
      <p>The page you are looking for does not exist.</p>
      <Link to="/" style={{ textDecoration: 'underline' }}>
        Go back to Home
      </Link>
    </div>
  );
};

export default NotFound;
