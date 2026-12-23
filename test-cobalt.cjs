fetch("https://api.cobalt.tools/api/json", {
    method: "POST",
    headers: {
        "Accept": "application/json",
        "Content-Type": "application/json"
    },
    body: JSON.stringify({
        url: "https://www.youtube.com/watch?v=8B7mPjibRmE",
        isAudioOnly: true
    })
}).then(res => res.json()).then(console.log).catch(console.error);
