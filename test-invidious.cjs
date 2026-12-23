fetch("https://inv.nadeko.net/api/v1/videos/8B7mPjibRmE")
  .then(res => res.json())
  .then(data => {
    if (data.formatStreams) {
        const audio = data.formatStreams.find(s => s.type.startsWith("audio"));
        console.log("Stream URL:", audio?.url);
    } else {
        console.log("No formatStreams", data.error);
    }
  }).catch(err => console.error(err));
