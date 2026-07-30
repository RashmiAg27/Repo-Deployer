const { exec } = require("child_process");
const path = require("path");
const fs = require("fs");
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const mime = require("mime-types");
const Valkey = require("ioredis");

const serviceUri =
    "";

const s3Client = new S3Client({
    region: "",
    credentials: {
        accessKeyId: "",
        secretAccessKey: "",
    },
});

const publisher = new Valkey(serviceUri);
function publlishLog(log) {
    publisher.publish(`logs:${PROJECT_ID}`, JSON.stringify({ log }));
}

const PROJECT_ID = process.env.PROJECT_ID;

async function init() {
    console.log("Executing script.js");
    publlishLog('Build started...')
    const outDirPath = path.join(__dirname, "output");

    const p = exec(`cd ${outDirPath} && npm install && npm run build`);

    p.stdout.on("data", function (data) {
        console.log(data.toString());
        publlishLog(data.toString())
    });

    p.stdout.on("error", function (data) {
        console.log("Error", data.toString());
        console.log(`error: ${data.toString()}`);

    });

    p.on("close", async function () {
        console.log("Build Complete");
        publlishLog("Build Complete")
        const distFolderPath = path.join(__dirname, "output", "dist");
        const distFolderContents = fs.readdirSync(distFolderPath, {
            recursive: true,
        });

        
        publlishLog("Starting to upload");
        for (const file of distFolderContents) {
            const filePath = path.join(distFolderPath, file);
            if (fs.lstatSync(filePath).isDirectory()) continue;

            console.log("Uploading", filePath);
            publlishLog(`uploading ${file}`)

            const command = new PutObjectCommand({
                Bucket: "araj-repo-deployer-outputs",
                Key: `__outputs/${PROJECT_ID}/${file}`,
                Body: fs.createReadStream(filePath),
                ContentType: mime.lookup(filePath),
            });

            await s3Client.send(command);
            console.log("Uploaded", filePath);
            publlishLog(`uploaded ${file}`)
        }

        console.log("Done...");
        publlishLog(`done...`)
    });
}

init();
