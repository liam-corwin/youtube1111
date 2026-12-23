const YouTube = require("youtube-sr").default;
YouTube.search("Tazura_officiel", { limit: 10, type: "video" }).then(res => {
   console.log(res.length);
   console.log(res[0].title);
}).catch(console.error);
