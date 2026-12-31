// Holds a place of the page while what is on it is too short for that place, and gives it up as soon as the user scrolls: a
// scroll that ends anywhere but where the page was left counts, also one that comes back later. There is one for the page.
export function mountPagePlace(window) {
  let place = null, left = null;
  const now = () => ({ x: window.scrollX, y: window.scrollY });
  const at = ({ x, y }) => window.scrollX === x && window.scrollY === y;
  const scrolled = () => { if (place && !at(left)) place = null; };
  window.addEventListener('scroll', scrolled, { passive: true });
  return {
    // Where the page is to be, or null. To be asked before anything on the page changes, as that can move it too.
    held() {
      scrolled();
      return place;
    },
    // Takes the page there, as far as it goes by now; null lets go.
    hold(next) {
      place = next;
      if (!place) return;
      if (!at(place)) window.scrollTo(place.x, place.y);
      left = now();
    },
    dispose() {
      window.removeEventListener('scroll', scrolled);
      place = null;
    },
  };
}
