// Standalone offline QA for readback.py. Compile against a user-installed
// Chunker JAR. No CLI startup, network client, world conversion or game assets.
import com.hivemc.chunker.conversion.encoding.java.base.reader.util.MCAReader;
import com.hivemc.chunker.conversion.intermediate.column.chunk.ChunkCoordPair;
import com.hivemc.chunker.nbt.tags.Tag;
import com.hivemc.chunker.nbt.tags.collection.CompoundTag;
import com.hivemc.chunker.scheduling.task.Task;
import org.iq80.leveldb.*;
import org.iq80.leveldb.impl.Iq80DBFactory;
import java.nio.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.TimeUnit;

public final class ChunkerReadback {
    static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }

    // The offset table, Anvil record framing, compression and NBT parsing
    // belong to Chunker. Only the explicit state comparison below is local.
    static CompoundTag column(Path root, int version) throws Exception {
        CompoundTag metadata = Tag.readGZipJavaNBT(Files.readAllBytes(root.resolve("level.dat")));
        if (metadata.contains("Data")) metadata = metadata.getCompound("Data");
        check(metadata.getInt("DataVersion") == version, "level.dat version");
        try (var reader = new MCAReader(null, root.resolve("region/r.-1.0.mca").toFile())) {
            int[] offsets = reader.readOffsetTable();
            check(offsets.length == 1024 && offsets[31] > 0, "negative-X chunk offset");
            var nbt = reader.readColumn(new ChunkCoordPair(-1, 0), offsets[31])
                .future().get(10, TimeUnit.SECONDS);
            check(nbt != null && nbt.getInt("DataVersion") == version, "chunk version " + version);
            return version < 2860 ? nbt.getCompound("Level") : nbt;
        }
    }

    static int nibble(byte[] bytes, int i) {
        return (bytes[i / 2] >>> ((i % 2) * 4)) & 15;
    }

    static String[] states(CompoundTag chunk, int version) {
        check(chunk.getInt("xPos") == -1 && chunk.getInt("zPos") == 0, "wrong chunk");
        boolean modern = version >= 2860;
        var entities = chunk.getList(modern ? "block_entities" : "TileEntities", CompoundTag.class);
        check(entities.size() == 1, "lost chest");
        var chest = entities.get(0);
        check(chest.getString("id").equals("minecraft:chest") &&
            chest.getString("CustomName").equals("stock fixture") &&
            chest.getInt("x") == -2 && chest.getInt("y") == 64 && chest.getInt("z") == 0,
            "chest payload or position changed");
        var sections = chunk.getList(modern ? "sections" : "Sections", CompoundTag.class);
        var section = sections.get(0);
        check(section.getByte("Y") == 4, "wrong section");
        String[] cells = new String[4096];
        if (version <= 1343) {
            byte[] ids = section.getByteArray("Blocks");
            byte[] ext = section.getByteArray("Add");
            byte[] data = section.getByteArray("Data");
            check(ids.length == 4096 && data.length == 2048 && ext.length == 2048, "numeric section length");
            for (int i = 0; i < 4096; i++)
                cells[i] = ((ids[i] & 255) | (nibble(ext, i) << 8)) + ":" + nibble(data, i);
            check(cells[13].equals("35:15") && cells[81].equals("1793:0"), "adjacent data/Add nibble");
        } else {
            var blocks = modern ? section.getCompound("block_states") : section;
            var palette = blocks.getList(modern ? "palette" : "Palette", CompoundTag.class);
            long[] words = blocks.getLongArray(modern ? "data" : "BlockStates");
            int bits = Math.max(4, 32 - Integer.numberOfLeadingZeros(palette.size() - 1));
            int per = 64 / bits;
            boolean tight = version < 2566;
            check(words.length == (tight ? 4096 * bits / 64 : (4096 + per - 1) / per), "packed word count");
            for (int i = 0; i < 4096; i++) {
                int bit = tight ? i * bits : 64 * (i / per) + bits * (i % per);
                int word = bit / 64, shift = bit % 64;
                long code = words[word] >>> shift;
                if (shift + bits > 64) code |= words[word + 1] << (64 - shift);
                int id = (int) (code & ((1L << bits) - 1));
                cells[i] = palette.get(id).getString("Name");
            }
        }
        return cells;
    }

    static void javaCase(Path dir, int version) throws Exception {
        var before = column(dir.resolve("input"), version);
        var after = column(dir.resolve("output"), version);
        var a = states(before, version);
        var b = states(after, version);
        for (int i = 0; i < 4096; i++) {
            if (i == 12) {
                check(a[i].equals(version <= 1343 ? "35:14" : "minecraft:stone"), "unexpected original " + a[i]);
                check(b[i].equals(version <= 1343 ? "41:0" : "minecraft:gold_block"), "wrong target " + b[i]);
            } else check(a[i].equals(b[i]), "unintended change in section slot " + i);
        }
        for (String file : List.of("level.dat", "DIM-1/region/r.-1.0.mca", "DIM1/region/r.-1.0.mca")) {
            check(Files.mismatch(dir.resolve("input").resolve(file), dir.resolve("output").resolve(file)) == -1,
                "unmodified dimension or level changed: " + file);
        }
        System.out.println("Java " + version + " 4096 cells, 1 change, chest and 2 dimensions preserved");
    }

    // IQ80 performs real LevelDB recovery. It may write lock files, rebuild
    // tables and rotate logs, so open ONLY the runner's disposable copies.
    static Map<String, byte[]> scan(String scratch) throws Exception {
        var rows = new TreeMap<String, byte[]>();
        var opts = new Options().createIfMissing(false).paranoidChecks(true).compressionType(CompressionType.ZLIB_RAW);
        try (DB db = Iq80DBFactory.factory.open(Path.of(scratch, "db").toFile(), opts);
             DBIterator it = db.iterator(new ReadOptions().verifyChecksums(true))) {
            for (it.seekToFirst(); it.hasNext();) {
                var entry = it.next();
                check(rows.put(HexFormat.of().formatHex(entry.getKey()), entry.getValue()) == null, "duplicate key");
            }
        }
        return rows;
    }

    static Map<String,byte[]> reopened(String scratch) throws Exception {
        var first = scan(scratch);
        var second = scan(scratch);
        check(first.keySet().equals(second.keySet()), "DB keys changed after reopen");
        for (String key : first.keySet())
            check(Arrays.equals(first.get(key), second.get(key)), "recovery changed a logical value");
        return first;
    }

    record Cell(String name, String nbt) {}
    static Cell[][] unpack(byte[] bytes, int section) throws Exception {
        var b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        int version = b.get();
        check(version == 8 || version == 9, "expected v8 or v9");
        int count = b.get() & 255;
        check(count >= 1 && count <= 2 && (version == 8 || b.get() == section), "layer count or Y");
        Cell[][] result = new Cell[count][4096];
        for (var layer : result) {
            int header = b.get() & 255, bits = header >>> 1;
            check((header & 1) == 0 && bits <= 16, "runtime block or invalid width");
            int per = bits == 0 ? 0 : 32 / bits;
            int[] words = new int[bits == 0 ? 0 : (4096 + per - 1) / per];
            for (int i = 0; i < words.length; i++) words[i] = b.getInt();
            int length = bits == 0 ? 1 : b.getInt();
            check(length > 0 && length <= 4096, "palette size");
            var palette = new Cell[length];
            for (int i = 0; i < length; i++) {
                int start = b.position();
                var tag = Tag.readBedrockNBT(b);
                check(tag.getInt("version") == 18087969, "Bedrock palette version");
                palette[i] = new Cell(tag.getString("name"), HexFormat.of().formatHex(bytes, start, b.position()));
            }
            for (int i = 0; i < layer.length; i++) {
                int id = bits == 0 ? 0 : (words[i / per] >>> (bits * (i % per))) & ((1 << bits) - 1);
                layer[i] = palette[id];
            }
        }
        check(!b.hasRemaining(), "trailing subchunk data");
        return result;
    }

    static void bedrock() throws Exception {
        var before = reopened("before");
        var after = reopened("after");
        check(before.size() == 8 && before.keySet().equals(after.keySet()), "unexpected DB keys");
        var expected = Map.of("-1,-12,3", "minecraft:gold_block", "15,64,2", "minecraft:gold_block", "17,64,2", "minecraft:glass");
        var changed = new HashMap<String,String>();
        int cells = 0, water = 0, chests = 0, dims = 0;
        for (String key : before.keySet()) {
            byte[] raw = HexFormat.of().parseHex(key);
            int n = raw.length;
            if (n == 9 && raw[8] == 49) {
                var chest = Tag.readBedrockNBT(after.get(key));
                check(chest.getString("id").equals("Chest") && chest.getString("CustomName").equals("QA")
                    && chest.getInt("x") == -4 && chest.getInt("y") == -11 && chest.getInt("z") == 3, "changed chest");
                chests++;
            }
            if (!((n == 10 || n == 14) && raw[n-2] == 47)) {
                check(Arrays.equals(before.get(key),after.get(key)), "non-section value changed");
                continue;
            }
            var data = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN);
            int cx = data.getInt(), cz = data.getInt(), dim = n == 10 ? 0 : data.getInt(), sy = raw[n-1];
            if (dim != 0) {
                check(Arrays.equals(before.get(key),after.get(key)), "another dimension changed");
                dims |= 1 << dim;
            }
            int format = dim == 0 && cx == 1 ? 8 : 9;
            check(before.get(key)[0] == format && after.get(key)[0] == format, "subchunk format changed");
            var a = unpack(before.get(key), sy);
            var b = unpack(after.get(key), sy);
            check(a.length == b.length, "lost storage layer");
            for (int l = 0; l < a.length; l++) for (int i = 0; i < 4096; i++) {
                cells++;
                var pos = (16*cx+(i>>8))+","+(16*sy+(i&15))+","+(16*cz+((i>>4)&15));
                if (dim == 0 && l == 1 && pos.equals("-12,-12,7") && b[l][i].name.equals("minecraft:water")) water++;
                if (dim == 0 && pos.equals("16,64,2"))
                    check(b[l][i].name.equals("minecraft:cobblestone"), "asset hole overwritten");
                if (a[l][i].equals(b[l][i])) continue;
                check(l == 0 && dim == 0 && a[l][i].name.equals("minecraft:cobblestone"), "unexpected edit " + pos);
                changed.put(pos, b[l][i].name);
            }
        }
        check(cells == 24576 && chests == 1 && dims == 6 && water == 1, "Bedrock evidence incomplete");
        check(changed.equals(expected), "unexpected material, hole or coordinate " + changed);
        System.out.println("Bedrock IQ80: reopened, 8 keys, 24576 layer slots, 3 changes, sparse hole, water, chest and 2 dimensions preserved");
    }

    public static void main(String[] args) throws Exception {
        check(args.length == 0 && Files.exists(Path.of(".generated-owf-fixtures")), "use readback.py");
        try (var env = Task.environment("offline-owf", 2, Throwable::printStackTrace, (k,v) -> {})) {
            for (String version : Files.readAllLines(Path.of("versions.txt"))) {
                javaCase(Path.of("synthetic", "java-" + version), Integer.parseInt(version));
            }
        }
        bedrock();
    }
}
