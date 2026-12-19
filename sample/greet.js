// Sample code for trying out review comments. Not part of Palantír.

export function greet(name) {
  const trimmed = name.trim();
  return "Hello, " + trimmed + "!";
}

export function farewell(name) {
  const trimmed = name.trim();
  return "Goodbye, " + trimmed + "!";
}

export function shout(text) {
  return text.toUpperCase() + "!";
}
