const YouTube = require("youtube-sr").default;
YouTube.search("https://www.youtube.com/@Tazura_officiel/videos", { limit: 5, type: "video" })
  .then(x => console.log(x))
  .catch(console.error);
