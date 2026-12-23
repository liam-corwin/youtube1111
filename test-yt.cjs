const YouTube = require("youtube-sr").default;
YouTube.search("https://www.youtube.com/@Tazura_officiel", { limit: 5 })
  .then(x => console.log(x.map(v => v.title)))
  .catch(console.error);
