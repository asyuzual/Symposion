// An in-memory example. Both posts reuse the same photo.
export function album() {
  const posts = new Map([["a", "photo"], ["b", "photo"]]);
  const files = new Set(["photo"]);

  return {
    visible(post) {
      return files.has(posts.get(post));
    },
    hasFile() {
      return files.has("photo");
    },
    remove(post, checkReferences = false) {
      const file = posts.get(post);
      if (!posts.delete(post)) return;
      if (checkReferences && [...posts.values()].includes(file)) return;
      files.delete(file);
    },
  };
}
