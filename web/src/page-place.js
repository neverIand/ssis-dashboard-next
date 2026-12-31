// Holds a place of the page while what is on it is too short for that place, and gives it up as soon as the user scrolls: a
// scroll that ends anywhere but where the page was left counts, also one that comes back later.
export function mountPagePlace(window) {
  let place = null, left = null;
  const scrolled = () => { if (window.scrollY !== left) place = null; };
  window.addEventListener('scroll', scrolled, { passive: true });
  return {
    // Where the page is to be, or null. To be asked before anything on the page changes, as that can move it too.
    held() {
      if (place) scrolled();
      return place;
    },
    // Takes the page there, as far as it goes by now; null lets go.
    hold(next) {
      place = next;
      if (!place) return;
      if (window.scrollX !== place.x || window.scrollY !== place.y) window.scrollTo(place.x, place.y);
      left = window.scrollY;
    },
    dispose() {
      window.removeEventListener('scroll', scrolled);
      place = null;
    },
  };
}
