// TWINT returns here after paying: Stripe appends the payment's client secret to the
// address; it is removed from the address bar and the history at once.
if (window.location.search) {
  window.history.replaceState(null, '', window.location.pathname);
}
