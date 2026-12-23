const https = require('https');

function fetchChannelVideos(channelId) {
    return new Promise((resolve, reject) => {
        https.get(`https://www.youtube.com/${channelId}/videos`, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                const match = data.match(/var ytInitialData = ({.*?});/);
                if (match) {
                    try {
                        const parsed = JSON.parse(match[1]);
                        const fs = require('fs');
                        fs.writeFileSync('ytInitialData.json', JSON.stringify(parsed, null, 2));
                        console.log("Written to ytInitialData.json");
                        resolve();
                    } catch(e) {
                        reject(e);
                    }
                } else {
                    reject(new Error("ytInitialData not found"));
                }
            });
        }).on('error', reject);
    });
}

fetchChannelVideos('@Tazura_officiel').then(() => {}).catch(console.error);
