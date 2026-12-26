package com.resolver.client;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.util.Locale;
import java.util.concurrent.*;
import okhttp3.*;
import okio.BufferedSink;

// Video bytes never cross the Capacitor JS bridge. Only the picker grants access to an upload.
@CapacitorPlugin(name = "ComfyVideo")
public class ComfyVideoPlugin extends Plugin {
    private static final String EXT = "(mp4|webm|mov|mkv|m4v|avi|mpeg|mpg|3gp|ts|mts|wmv|flv|ogv|m2ts|mxf)";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final OkHttpClient http = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(15,TimeUnit.SECONDS).readTimeout(120,TimeUnit.SECONDS)
        .writeTimeout(120,TimeUnit.SECONDS).build();

    private File directory() {
        return new File(getContext().getCacheDir(), "comfy-video");
    }

    @Override public void load() {
        worker.execute(() -> {
            File[] old = directory().listFiles();
            if (old != null) for (File f : old) if (f.lastModified() < System.currentTimeMillis()-86400000L) f.delete();
        });
    }

    private Request.Builder request(PluginCall call, String endpoint) throws IOException {
        HttpUrl url = HttpUrl.parse(call.getString("url",""));
        if (url == null || !url.encodedPath().endsWith(endpoint) || !url.username().isEmpty()
                || !url.password().isEmpty()) throw new IOException("Invalid ComfyUI address");
        Request.Builder req = new Request.Builder().url(url);
        JSObject headers = call.getObject("headers", new JSObject());
        for (String key : new String[]{"Authorization","X-API-Key","CF-Access-Client-Id",
                "CF-Access-Client-Secret","ngrok-skip-browser-warning"}) {
            if (headers.has(key)) {
                if (!url.isHttps()) throw new IOException("Remote credentials require HTTPS");
                req.header(key, headers.getString(key,""));
            }
        }
        return req;
    }

    private static ResponseBody checked(Response response) throws IOException {
        if (!response.isSuccessful() || response.body()==null)
            throw new IOException("ComfyUI HTTP " + response.code() +
                (response.code()==413 ? ". Clip exceeds the server or proxy upload limit." : ""));
        if (response.header("Content-Type","").toLowerCase(Locale.ROOT).contains("text/html"))
            throw new IOException("ComfyUI returned a login page");
        return response.body();
    }

    @PluginMethod public void upload(PluginCall call) {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("video/*");
        try { startActivityForResult(call,picker,"picked"); }
        catch (RuntimeException e) { call.reject("No Android video picker available"); }
    }

    private Uri selected(PluginCall call, ActivityResult result) {
        Uri uri = result.getData()==null ? null : result.getData().getData();
        if (result.getResultCode()!=Activity.RESULT_OK || uri==null) {
            call.resolve(new JSObject().put("cancelled",true));
            return null;
        }
        if (!"content".equals(uri.getScheme())) {
            call.reject("Select a file using the Android picker");
            return null;
        }
        return uri;
    }

    @ActivityCallback private void picked(PluginCall call, ActivityResult result) {
        if (call==null) return;
        Uri uri = selected(call,result);
        if (uri==null) return;
        worker.execute(() -> {
            try {
                String name;
                long size;
                try (Cursor c=getContext().getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE},null,null,null)) {
                    if (c==null || !c.moveToFirst()) throw new IOException("Cannot read video name");
                    name = c.getString(0);
                    size = c.isNull(1) ? -1 : c.getLong(1);
                }
                if (name==null || !name.matches("(?i).+\\."+EXT) || size==0)
                    throw new IOException("Choose a supported video file");
                String mime=getContext().getContentResolver().getType(uri);
                RequestBody clip = new RequestBody() {
                    @Override public long contentLength() { return size; }
                    @Override public MediaType contentType() {
                        return MediaType.parse(mime!=null && mime.startsWith("video/") ? mime : "application/octet-stream");
                    }
                    @Override public void writeTo(BufferedSink sink) throws IOException {
                        try (InputStream in=getContext().getContentResolver().openInputStream(uri)) {
                            copy(in,sink.outputStream());
                        }
                    }
                };
                RequestBody form = new MultipartBody.Builder().setType(MultipartBody.FORM)
                    .addFormDataPart("type","input")
                    .addFormDataPart("image",name.replaceAll("[^a-zA-Z0-9. _-]","_"),clip).build();
                Request req=request(call,"/upload/image").post(form).build();
                try (Response response=http.newCall(req).execute()) {
                    ResponseBody body=checked(response);
                    if (body.source().request(1024*1024)) throw new IOException("Invalid upload response");
                    call.resolve(new JSObject(body.string()));
                }
            } catch (Exception e) { call.reject("Video upload failed. " + e.getMessage()); }
        });
    }

    private static long copy(InputStream in, OutputStream out) throws IOException {
        if (in==null || out==null) throw new IOException("Cannot open video");
        byte[] buf = new byte[65536];
        long total=0;
        for (int n; (n=in.read(buf))!=-1;) {
            out.write(buf,0,n);
            total+=n;
        }
        if (total==0) throw new IOException("Empty video");
        return total;
    }

    @PluginMethod public void download(PluginCall call) {
        worker.execute(() -> {
            File file=null;
            try {
                Request req=request(call,"/view").build();
                try (Response response=http.newCall(req).execute()) {
                    ResponseBody body=checked(response);
                    String type=response.header("Content-Type","").toLowerCase(Locale.ROOT);
                    if (type.startsWith("text/") || type.contains("json") || type.startsWith("image/"))
                        throw new IOException("Expected a video file");
                    File dir=directory();
                    dir.mkdirs();
                    if (body.contentLength()>dir.getUsableSpace()) throw new IOException("Insufficient storage");
                    String ext=call.getString("extension","mp4");
                    if (!ext.matches(EXT)) throw new IOException("Invalid video extension");
                    file=File.createTempFile("clip-", "."+ext, dir);
                    try (OutputStream out=new FileOutputStream(file)) {
                        long size=copy(body.byteStream(),out);
                        if (body.contentLength()>=0 && size!=body.contentLength()) throw new IOException("Incomplete video");
                    }
                    call.resolve(new JSObject().put("file",file.getName()).put("uri",Uri.fromFile(file).toString()));
                }
            } catch(Exception e) {
                if (file!=null) file.delete();
                call.reject("Video download failed. " + e.getMessage());
            }
        });
    }

    private File cached(PluginCall call) {
        String name=call.getString("file","");
        return name.matches("clip-[a-zA-Z0-9_-]+\\.[a-z0-9]{1,8}") ? new File(directory(),name) : null;
    }

    private File history(PluginCall call) {
        File cache=cached(call);
        return cache==null ? null : new File(new File(getContext().getNoBackupFilesDir(),"comfy-video"),cache.getName());
    }

    // Outputs and History have independent lifetimes. Link the same bytes when the filesystem allows it.
    private static void linkOrCopy(File src, File dest) throws IOException {
        if (!src.isFile() || dest.exists()) throw new IOException("Invalid video file");
        dest.getParentFile().mkdirs();
        try {
            android.system.Os.link(src.getPath(),dest.getPath());
        } catch (android.system.ErrnoException e) {
            if (!dest.createNewFile()) throw new IOException("Cannot create video");
            try (InputStream in=new FileInputStream(src); OutputStream out=new FileOutputStream(dest)) {
                copy(in,out);
            } catch (IOException failure) {
                dest.delete();
                throw failure;
            }
        }
    }

    @PluginMethod public void retain(PluginCall call) {
        worker.execute(() -> {
            try {
                File dest=history(call);
                if (dest==null) throw new IOException("Invalid video filename");
                linkOrCopy(cached(call),dest);
                call.resolve();
            } catch (Exception e) { call.reject("Could not keep video in History. "+e.getMessage()); }
        });
    }

    @PluginMethod public void openHistory(PluginCall call) {
        File file=history(call);
        if (file==null || !file.isFile()) { call.reject("Video no longer available"); return; }
        call.resolve(new JSObject().put("uri",Uri.fromFile(file).toString()));
    }

    @PluginMethod public void removeHistory(PluginCall call) {
        File file=history(call);
        if (file!=null && file.exists() && !file.delete()) { call.reject("Could not delete video"); return; }
        call.resolve();
    }

    @PluginMethod public void stageShare(PluginCall call) {
        worker.execute(() -> {
            try {
                File file=history(call);
                if (file==null) throw new IOException("Invalid video filename");
                File dir=new File(getContext().getCacheDir(),"share");
                if (call.getBoolean("reset",false)) {
                    File[] old=dir.listFiles();
                    if (old!=null) for (File f:old) f.delete();
                }
                linkOrCopy(file,new File(dir,file.getName()));
                call.resolve();
            } catch (Exception e) { call.reject("Could not share video. "+e.getMessage()); }
        });
    }

    private File saveSource(PluginCall call) {
        return call.getBoolean("history",false) ? history(call) : cached(call);
    }

    @PluginMethod public void discard(PluginCall call) {
        File file=cached(call);
        if (file!=null) file.delete();
        call.resolve();
    }

    @PluginMethod public void save(PluginCall call) {
        File file=saveSource(call);
        if (file==null || !file.isFile()) { call.reject("Video is no longer cached"); return; }
        String name=call.getString("name",file.getName()).replaceAll("[/\\\\\\p{Cntrl}]","_");
        String mime=android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.getName().split("\\.")[1]);
        Intent picker=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime!=null ? mime : "application/octet-stream").putExtra(Intent.EXTRA_TITLE,name);
        try { startActivityForResult(call,picker,"savePicked"); }
        catch (RuntimeException e) { call.reject("No Android file picker available"); }
    }

    @ActivityCallback private void savePicked(PluginCall call, ActivityResult result) {
        if (call==null) return;
        Uri uri=selected(call,result);
        if (uri==null) return;
        worker.execute(() -> {
            try (InputStream in=new FileInputStream(saveSource(call));
                 OutputStream out=getContext().getContentResolver().openOutputStream(uri,"wt")) {
                copy(in,out);
            } catch(Exception e) { call.reject("Could not save video. " + e.getMessage()); return; }
            call.resolve();
        });
    }

    @Override protected void handleOnDestroy() {
        http.dispatcher().cancelAll();
        worker.shutdownNow();
        super.handleOnDestroy();
    }
}
