// Holds a place of the page while what is on it is too short for that place, and gives it up as soon as the user scrolls: a
// scroll that ends anywhere but where the page was left counts, also one that comes back later. There is one for the page.
// A place that is released no longer moves the page; the next view can still ask for it, where this one was too short.
export function mountPagePlace(window) {
  let place = null, left = null, holding = false;
  const now = () => ({ x: window.scrollX, y: window.scrollY });
  const at = ({ x, y }) => window.scrollX === x && window.scrollY === y;
  const scrolled = () => { if (place && !at(left)) place = null; };
  window.addEventListener('scroll', scrolled, { passive: true });
  return {
    // Where the page is to be, or null. To be asked before anything on the page changes, as that can move it too.
    held() {
      scrolled();
      return holding ? place : null;
    },
    // The same, also after it was released.
    wanted() {
      scrolled();
      return place;
    },
    // Takes the page there, as far as it goes by now; null forgets the place.
    hold(next) {
      place = next;
      holding = place !== null;
      if (!place) return;
      if (!at(place)) window.scrollTo(place.x, place.y);
      left = now();
    },
    release() { holding = false; },
    dispose() {
      window.removeEventListener('scroll', scrolled);
      place = null;
    },
  };
}
