// The unified community already has real conversations, social feed, media,
// marketplace and services. Keep legacy deep-section entry points, but don't
// fetch or render a duplicate preview menu before opening the real pane.
const ROUTES = Object.freeze({
  chats: "novarium:dm",
  wall: "novarium:community",
  channels: "novarium:media",
});

export function open(context, section = "chats") {
  context.closeMobileMenu?.();
  context.dispatch(Object.hasOwn(ROUTES, section) ? ROUTES[section] : ROUTES.chats);
}
